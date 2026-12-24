package pk2

import "encoding/binary"

// cipher is a Blowfish instance with expanded subkeys.
type cipher struct {
	p  [18]uint32
	s0 [256]uint32
	s1 [256]uint32
	s2 [256]uint32
	s3 [256]uint32
}

// newBlowfish expands the Blowfish key schedule for the given key (1..56 bytes).
func newBlowfish(key []byte) *cipher {
	c := &cipher{p: initP, s0: s0, s1: s1, s2: s2, s3: s3}

	// XOR the P-array with the key bytes, cycling (standard big-endian word
	// assembly; Silkroad's Blowfish only differs from the standard cipher in
	// its little-endian block I/O below).
	var j int
	for i := 0; i < 18; i++ {
		var w uint32
		for b := 0; b < 4; b++ {
			w = w<<8 | uint32(key[j])
			j++
			if j == len(key) {
				j = 0
			}
		}
		c.p[i] ^= w
	}

	var l, r uint32
	for i := 0; i < 18; i += 2 {
		l, r = c.encryptBlock(l, r)
		c.p[i], c.p[i+1] = l, r
	}
	for _, box := range []*[256]uint32{&c.s0, &c.s1, &c.s2, &c.s3} {
		for i := 0; i < 256; i += 2 {
			l, r = c.encryptBlock(l, r)
			box[i], box[i+1] = l, r
		}
	}
	return c
}

func (c *cipher) f(x uint32) uint32 {
	return ((c.s0[byte(x>>24)] + c.s1[byte(x>>16)]) ^ c.s2[byte(x>>8)]) + c.s3[byte(x)]
}

func (c *cipher) encryptBlock(l, r uint32) (uint32, uint32) {
	for i := 0; i < 16; i += 2 {
		l ^= c.p[i]
		r ^= c.f(l)
		r ^= c.p[i+1]
		l ^= c.f(r)
	}
	l ^= c.p[16]
	r ^= c.p[17]
	return r, l
}

func (c *cipher) decryptBlock(l, r uint32) (uint32, uint32) {
	for i := 16; i > 0; i -= 2 {
		l ^= c.p[i+1]
		r ^= c.f(l)
		r ^= c.p[i]
		l ^= c.f(r)
	}
	l ^= c.p[1]
	r ^= c.p[0]
	return r, l
}

// decryptECB decrypts src in ECB mode (little-endian word order, as used by
// Silkroad). len(src) must be a multiple of 8.
func (c *cipher) decryptECB(dst, src []byte) {
	for off := 0; off+8 <= len(src); off += 8 {
		l := binary.LittleEndian.Uint32(src[off:])
		r := binary.LittleEndian.Uint32(src[off+4:])
		l, r = c.decryptBlock(l, r)
		binary.LittleEndian.PutUint32(dst[off:], l)
		binary.LittleEndian.PutUint32(dst[off+4:], r)
	}
}

// encryptECB encrypts src in ECB mode (little-endian word order, as used by
// Silkroad). len(src) must be a multiple of 8.
func (c *cipher) encryptECB(dst, src []byte) {
	for off := 0; off+8 <= len(src); off += 8 {
		l := binary.LittleEndian.Uint32(src[off:])
		r := binary.LittleEndian.Uint32(src[off+4:])
		l, r = c.encryptBlock(l, r)
		binary.LittleEndian.PutUint32(dst[off:], l)
		binary.LittleEndian.PutUint32(dst[off+4:], r)
	}
}
