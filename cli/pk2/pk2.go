// Package pk2 reads Silkroad Online PK2 archives: the directory tree,
// encryption and file payloads. The extract package builds on it to pull the
// textdata ref files into a SQLite database.
//
// Layout (all little-endian):
//
//	[0..256)            header: signature[30], version u32, encrypted u8,
//	                    checksum[16], payload[205]
//	[256..)             directory blocks, 2560 bytes each (20 entries x 128),
//	                    Blowfish-ECB encrypted when the header says so
//
// Directory entries form a tree; folders point at the position of their first
// block, files at the position of their (unencrypted) payload. A block whose
// 20th entry has nextBlock > 0 continues in another block. The "." and ".."
// entries are navigational and must be skipped when walking the tree.
package pk2

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
)

const (
	entrySize       = 128
	dirBlockSize    = entriesPerBlock * entrySize
	entriesPerBlock = 20
	headerSize      = 256
	rootBlockPos    = 256
)

const (
	entryFree   = 0
	entryFolder = 1
	entryFile   = 2
)

type File struct {
	Name string
	Path string // full path with '/' separators
	Pos  int64
	Size int32
}

type Archive struct {
	f      *os.File
	size   int64
	bf     *cipher
	files  []*File
	byPath map[string]*File // normalized path -> file
}

// Open opens an archive and parses the whole directory tree. Password is
// usually DefaultPassword; pass "" to try the default. Returns an error if the
// decryption checksum does not match.
func Open(path, password string) (*Archive, error) {
	if password == "" {
		password = DefaultPassword
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	st, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, err
	}

	a := &Archive{f: f, size: st.Size(), byPath: map[string]*File{}}

	hdr := make([]byte, headerSize)
	if _, err := io.ReadFull(f, hdr); err != nil {
		f.Close()
		return nil, fmt.Errorf("pk2: reading header: %w", err)
	}
	encrypted := hdr[34] == 1
	checksum := hdr[35:51]

	if encrypted {
		key := DeriveKey(password, SilkroadBaseKey[:])
		bf := newBlowfish(key)
		if !keyMatchesChecksum(bf, checksum) {
			f.Close()
			return nil, errors.New("pk2: wrong key: header checksum mismatch")
		}
		a.bf = bf
	}

	blockCache := map[int64]*block{}
	if err := a.readFolder("", rootBlockPos, blockCache, map[string]bool{}); err != nil {
		f.Close()
		return nil, err
	}
	return a, nil
}

func (a *Archive) Close() error { return a.f.Close() }

type entry struct {
	typ       byte
	name      string
	pos       int64
	size      int32
	nextBlock int64
}

type block struct {
	entries [entriesPerBlock]entry
}

func (a *Archive) readBlock(pos int64) (*block, error) {
	if pos < 0 || pos+dirBlockSize > a.size {
		return nil, fmt.Errorf("pk2: block at %d out of range", pos)
	}
	raw := make([]byte, entriesPerBlock*entrySize)
	if _, err := a.f.ReadAt(raw, pos); err != nil {
		return nil, err
	}
	if a.bf != nil {
		dec := make([]byte, len(raw))
		a.bf.decryptECB(dec, raw)
		raw = dec
	}

	b := &block{}
	for i := range b.entries {
		e := &b.entries[i]
		off := i * entrySize
		e.typ = raw[off]
		name := raw[off+1 : off+90]
		if n := strings.IndexByte(string(name), 0); n >= 0 {
			name = name[:n]
		}
		e.name = strings.TrimSpace(string(name))
		e.pos = int64(binary.LittleEndian.Uint64(raw[off+106:]))
		e.size = int32(binary.LittleEndian.Uint32(raw[off+114:]))
		e.nextBlock = int64(binary.LittleEndian.Uint64(raw[off+118:]))
	}
	return b, nil
}

func (a *Archive) readBlocks(pos int64, cache map[int64]*block) ([]*block, error) {
	var blocks []*block
	seen := map[int64]bool{}
	for pos > 0 && !seen[pos] {
		seen[pos] = true
		b, ok := cache[pos]
		if !ok {
			var err error
			b, err = a.readBlock(pos)
			if err != nil {
				return nil, err
			}
			cache[pos] = b
		}
		blocks = append(blocks, b)
		if b.entries[entriesPerBlock-1].nextBlock <= 0 {
			break
		}
		pos = b.entries[entriesPerBlock-1].nextBlock
	}
	return blocks, nil
}

func (a *Archive) readFolder(path string, pos int64, cache map[int64]*block, seenDirs map[string]bool) error {
	blocks, err := a.readBlocks(pos, cache)
	if err != nil {
		return err
	}
	// Subfolders are read after the folder's own files so Files keeps the
	// same order the folder tree produced: own files first, then each
	// subfolder depth-first.
	type job struct {
		path string
		pos  int64
	}
	var jobs []job
	for _, b := range blocks {
		for i := range b.entries {
			e := &b.entries[i]
			if e.typ == entryFree {
				continue
			}
			// Skip navigational entries; entry 0 of a fresh folder block is
			// "." only in the classic layout, but skipping by name is safest.
			if e.name == "." || e.name == ".." {
				continue
			}
			p := path + "/" + e.name
			key := normPath(p)
			switch e.typ {
			case entryFolder:
				if seenDirs[key] {
					continue
				}
				seenDirs[key] = true
				jobs = append(jobs, job{path: p, pos: e.pos})
			case entryFile:
				if _, dup := a.byPath[key]; dup {
					continue
				}
				child := &File{Name: e.name, Path: p, Pos: e.pos, Size: e.size}
				a.byPath[key] = child
				a.files = append(a.files, child)
			}
		}
	}
	for _, j := range jobs {
		if err := a.readFolder(j.path, j.pos, cache, seenDirs); err != nil {
			return err
		}
	}
	return nil
}

func normPath(p string) string {
	return strings.ToLower(strings.Trim(strings.ReplaceAll(p, "\\", "/"), "/"))
}

func (a *Archive) Lookup(path string) *File {
	return a.byPath[normPath(path)]
}

func (a *Archive) ReadFile(path string) ([]byte, error) {
	f := a.Lookup(path)
	if f == nil {
		return nil, fmt.Errorf("pk2: file not found: %s", path)
	}
	return a.ReadFileAt(f)
}

func (a *Archive) ReadFileAt(f *File) ([]byte, error) {
	if f.Pos < 0 || f.Pos+int64(f.Size) > a.size {
		return nil, fmt.Errorf("pk2: file %s data out of range", f.Path)
	}
	buf := make([]byte, f.Size)
	if _, err := a.f.ReadAt(buf, f.Pos); err != nil {
		return nil, err
	}
	return buf, nil
}

func (a *Archive) Files() []*File {
	out := make([]*File, len(a.files))
	copy(out, a.files)
	return out
}
