package pk2

import (
	"encoding/binary"
	"fmt"
	"sort"
	"strings"
)

// BuildArchive assembles an encrypted PK2 archive containing the given files
// (paths use '/' separators), the inverse of Open. It produces the standard
// layout: 256-byte header, Blowfish-ECB-encrypted directory blocks (2560
// bytes, 20 x 128-byte entries, chained through the 20th entry's nextBlock
// when a folder needs more than 20 entries) and plaintext payloads. Used for
// fixtures and tests; the format carries no way to verify payload integrity.
func BuildArchive(files map[string][]byte, password string) ([]byte, error) {
	if password == "" {
		password = DefaultPassword
	}
	bf := newBlowfish(DeriveKey(password, SilkroadBaseKey[:]))

	type fileRec struct {
		data []byte
		pos  int64
	}
	type node struct {
		children map[string]*node
		files    map[string]*fileRec
		pos      int64 // first directory block
	}
	newNode := func() *node {
		return &node{children: map[string]*node{}, files: map[string]*fileRec{}}
	}
	root := newNode()

	for path, data := range files {
		parts := strings.Split(strings.Trim(path, "/"), "/")
		if len(parts) == 0 || parts[0] == "" {
			return nil, fmt.Errorf("pk2: bad archive path %q", path)
		}
		cur := root
		for _, part := range parts[:len(parts)-1] {
			nxt, ok := cur.children[part]
			if !ok {
				nxt = newNode()
				cur.children[part] = nxt
			}
			cur = nxt
		}
		cur.files[parts[len(parts)-1]] = &fileRec{data: data}
	}

	// One or more directory blocks per folder (chained when a folder holds
	// more than 20 entries), laid out after the header in walk order;
	// payloads follow all blocks.
	var folders []*node
	var walk func(n *node)
	walk = func(n *node) {
		folders = append(folders, n)
		childNames := make([]string, 0, len(n.children))
		for name := range n.children {
			childNames = append(childNames, name)
		}
		sort.Strings(childNames)
		for _, name := range childNames {
			walk(n.children[name])
		}
	}
	walk(root)

	blocksFor := func(n *node) int {
		entries := len(n.children) + len(n.files)
		if n := (entries + entriesPerBlock - 1) / entriesPerBlock; n > 0 {
			return n
		}
		return 1 // even empty folders occupy one block
	}
	dirSize := int64(entriesPerBlock * entrySize)
	dirStart := int64(headerSize)
	pos := dirStart
	for _, n := range folders {
		n.pos = pos
		pos += int64(blocksFor(n)) * dirSize
	}
	payloadStart := pos

	hdr := make([]byte, headerSize)
	hdr[34] = 1 // encrypted
	enc := make([]byte, len(blowfishChecksum))
	bf.encryptECB(enc, []byte(blowfishChecksum))
	copy(hdr[35:51], enc)

	out := append([]byte{}, hdr...)
	var payloads [][]byte
	next := payloadStart
	for _, n := range folders {
		type entry struct {
			typ  byte
			name string
			pos  int64
			size int32
		}
		var entries []entry
		childNames := make([]string, 0, len(n.children))
		for name := range n.children {
			childNames = append(childNames, name)
		}
		sort.Strings(childNames)
		for _, name := range childNames {
			entries = append(entries, entry{entryFolder, name, n.children[name].pos, 0})
		}
		fileNames := make([]string, 0, len(n.files))
		for name := range n.files {
			fileNames = append(fileNames, name)
		}
		sort.Strings(fileNames)
		for _, name := range fileNames {
			f := n.files[name]
			f.pos = next
			next += int64(len(f.data))
			payloads = append(payloads, f.data)
			entries = append(entries, entry{entryFile, name, f.pos, int32(len(f.data))})
		}

		// Emit the folder's directory blocks, chaining each block's 20th
		// entry to the next one.
		total := len(entries)
		if total == 0 {
			total = 1 // keep one (empty) block for empty folders
		}
		for start := 0; start < total; start += entriesPerBlock {
			end := start + entriesPerBlock
			if end > total {
				end = total
			}
			raw := make([]byte, entriesPerBlock*entrySize)
			for i, e := range entries[start:end] {
				off := i * entrySize
				raw[off] = e.typ
				copy(raw[off+1:], e.name)
				binary.LittleEndian.PutUint64(raw[off+106:], uint64(e.pos))
				binary.LittleEndian.PutUint32(raw[off+114:], uint32(e.size))
			}
			if end < total { // more entries follow in the next block
				lastOff := (entriesPerBlock - 1) * entrySize
				nextBlock := n.pos + int64(start/entriesPerBlock+1)*dirSize
				binary.LittleEndian.PutUint64(raw[lastOff+118:], uint64(nextBlock))
			}
			block := make([]byte, len(raw))
			bf.encryptECB(block, raw)
			out = append(out, block...)
		}
	}
	for _, p := range payloads {
		out = append(out, p...)
	}
	return out, nil
}
