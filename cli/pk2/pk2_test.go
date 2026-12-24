package pk2

import (
	"encoding/binary"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// buildEntry encodes a 128-byte directory entry (layout mirrored from
// readBlock: type, name[81], position@106, size@114, nextChain@118).
func buildEntry(typ byte, name string, pos int64, size int32, next int64) []byte {
	e := make([]byte, entrySize)
	e[0] = typ
	copy(e[1:1+len(name)], name)
	binary.LittleEndian.PutUint64(e[106:], uint64(pos))
	binary.LittleEndian.PutUint32(e[114:], uint32(size))
	binary.LittleEndian.PutUint64(e[118:], uint64(next))
	return e
}

// buildBlock assembles 20 entries into a Blowfish-ECB-encrypted 2560-byte
// directory block.
func buildBlock(bf *cipher, entries [][]byte) []byte {
	raw := make([]byte, entriesPerBlock*entrySize)
	for i, e := range entries {
		copy(raw[i*entrySize:], e)
	}
	enc := make([]byte, len(raw))
	bf.encryptECB(enc, raw)
	return enc
}

// writeArchive creates a minimal encrypted PK2:
//
//	root block @256 -> folder "textdata" @block2
//	block2          -> file "ItemData.txt" (payload stored plaintext)
func writeArchive(t *testing.T, payload []byte) string {
	t.Helper()
	bf := newBlowfish(DeriveKey(DefaultPassword, SilkroadBaseKey[:]))

	const (
		block2Pos  = int64(256 + 2560)
		payloadPos = int64(256 + 2*2560)
	)
	payloadSize := int32(len(payload))

	// Header: encrypted flag + "Joymax Pak File" checksum for key validation.
	hdr := make([]byte, headerSize)
	hdr[0] = 'P'
	hdr[34] = 1
	enc := make([]byte, 16)
	bf.encryptECB(enc, []byte(blowfishChecksum))
	copy(hdr[35:51], enc)

	root := buildBlock(bf, [][]byte{
		buildEntry(entryFolder, "textdata", block2Pos, 0, 0),
		buildEntry(entryFolder, ".", 0, 0, 0),
		buildEntry(entryFolder, "..", 0, 0, 0),
	})
	textdata := buildBlock(bf, [][]byte{
		buildEntry(entryFile, "ItemData.txt", payloadPos, payloadSize, 0),
	})

	path := filepath.Join(t.TempDir(), "test.pk2")
	var f []byte
	f = append(f, hdr...)
	f = append(f, root...)
	f = append(f, textdata...)
	f = append(f, payload...)
	if err := os.WriteFile(path, f, 0o644); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestOpenAndRead(t *testing.T) {
	payload := []byte("1\t55\tITEM_ETC_HP_POTION_01\r\n1\t56\tITEM_ETC_HP_POTION_02\r\n")
	path := writeArchive(t, payload)

	a, err := Open(path, "")
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer a.Close()

	if got := a.Lookup("textdata/ItemData.txt"); got == nil {
		t.Fatal("Lookup returned nil")
	} else if got.Size != int32(len(payload)) {
		t.Errorf("Size = %d, want %d", got.Size, len(payload))
	}

	data, err := a.ReadFile("TEXTDATA/itemdata.txt") // case-insensitive
	if err != nil {
		t.Fatalf("ReadFile: %v", err)
	}
	if string(data) != string(payload) {
		t.Errorf("payload mismatch: %q", data)
	}
	if files := a.Files(); len(files) != 1 {
		t.Errorf("Files() = %d, want 1", len(files))
	}
}

func TestOpenWrongPassword(t *testing.T) {
	path := writeArchive(t, []byte("x"))
	if _, err := Open(path, "wrongpassword"); err == nil {
		t.Fatal("expected checksum mismatch error")
	} else if !strings.Contains(err.Error(), "checksum") {
		t.Errorf("unexpected error: %v", err)
	}
}

func TestReadFileMissing(t *testing.T) {
	path := writeArchive(t, []byte("x"))
	a, err := Open(path, "")
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	if _, err := a.ReadFile("textdata/nope.txt"); err == nil {
		t.Fatal("expected error for missing file")
	}
}

// TestOpenChainedDirectory verifies folders with more than 20 entries chain
// into continuation blocks (the e2e fixture crossed this limit).
func TestOpenChainedDirectory(t *testing.T) {
	files := map[string][]byte{}
	want := map[string]string{}
	for i := 0; i < 55; i++ {
		name := fmt.Sprintf("file_%02d.txt", i)
		files["many/"+name] = []byte(name)
		want[name] = name
	}
	raw, err := BuildArchive(files, DefaultPassword)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "chain.pk2")
	if err := os.WriteFile(path, raw, 0o644); err != nil {
		t.Fatal(err)
	}
	a, err := Open(path, "")
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()

	got := a.Files()
	if len(got) != 55 {
		t.Fatalf("Files() = %d, want 55", len(got))
	}
	for _, f := range got {
		data, err := a.ReadFileAt(f)
		if err != nil {
			t.Fatal(err)
		}
		if string(data) != want[f.Name] {
			t.Fatalf("payload mismatch for %s", f.Name)
		}
	}
}
