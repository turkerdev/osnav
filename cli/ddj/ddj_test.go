package ddj

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/png"
	"testing"
)

// buildDDS assembles a minimal DDS buffer: header with the given dimensions
// and pixel format, followed by texels.
func buildDDS(w, h int, pf [32]byte, texels []byte) []byte {
	dds := make([]byte, ddsHeaderSize+len(texels))
	dds[0], dds[1], dds[2], dds[3] = 'D', 'D', 'S', ' '
	setU32(dds, 4, 124)
	setU32(dds, 8, 0x1007) // caps|height|width|pixelformat flags
	setU32(dds, 12, uint32(h))
	setU32(dds, 16, uint32(w))
	copy(dds[76:76+32], pf[:]) // pixel format struct (includes its size field)
	copy(dds[128:], texels)
	return dds
}

func setU32(b []byte, off int, v uint32) {
	b[off], b[off+1], b[off+2], b[off+3] = byte(v), byte(v>>8), byte(v>>16), byte(v>>24)
}

// uncompressedPixelFormat returns the 32-byte DDS pixel format block for a
// mask-based format. Struct layout: size@0, flags@4, fourCC@8, bitCount@12,
// masks@16/20/24/28.
func uncompressedPixelFormat(bitCount uint32, r, g, b, a uint32) [32]byte {
	var pf [32]byte
	setU32(pf[:], 0, 32)       // struct size
	setU32(pf[:], 4, 0x40|0x1) // DDPF_RGB | DDPF_ALPHAPIXELS
	setU32(pf[:], 12, bitCount)
	setU32(pf[:], 16, r)
	setU32(pf[:], 20, g)
	setU32(pf[:], 24, b)
	setU32(pf[:], 28, a)
	return pf
}

func fourCCPixelFormat(cc string) [32]byte {
	var pf [32]byte
	setU32(pf[:], 0, 32)
	setU32(pf[:], 4, 0x4) // DDPF_FOURCC
	copy(pf[8:12], cc)
	return pf
}

func TestDecodeUncompressedARGB(t *testing.T) {
	// 2x2 A8R8G8B8: little-endian pixel = BB GG RR AA.
	pixels := []byte{
		0x11, 0x22, 0x33, 0xFF, // opaque red-ish
		0x00, 0x00, 0xFF, 0x80, // half-transparent blue
		0x00, 0xFF, 0x00, 0x40, // green
		0xFF, 0xFF, 0xFF, 0x00, // fully transparent white
	}
	dds := buildDDS(2, 2, uncompressedPixelFormat(32, 0x00FF0000, 0x0000FF00, 0x000000FF, 0xFF000000), pixels)
	img, err := Decode(dds)
	if err != nil {
		t.Fatal(err)
	}
	if img.Width != 2 || img.Height != 2 || img.Format != "rgb32a" {
		t.Fatalf("meta = %dx%d %s", img.Width, img.Height, img.Format)
	}
	px := img.Pix.Pix
	// NRGBA order: R,G,B,A — channels scale 1:1 for 8-bit masks.
	want := []uint8{0x33, 0x22, 0x11, 0xFF, 0xFF, 0x00, 0x00, 0x80, 0x00, 0xFF, 0x00, 0x40, 0xFF, 0xFF, 0xFF, 0x00}
	if !bytes.Equal(px, want) {
		t.Fatalf("pixels = %v, want %v", px, want)
	}
}

func TestDecodeDDJHeaderStripped(t *testing.T) {
	dds := buildDDS(2, 2, uncompressedPixelFormat(32, 0x00FF0000, 0x0000FF00, 0x000000FF, 0xFF000000), make([]byte, 16))
	ddj := make([]byte, ddjHeaderSize)
	copy(ddj, "JMXVDDJ 1000")
	// size + type fields (DDS length + 8, type 3).
	setU32(ddj, 12, uint32(len(dds)+8))
	setU32(ddj, 16, 3)
	ddj = append(ddj, dds...)
	img, err := Decode(ddj)
	if err != nil {
		t.Fatal(err)
	}
	if img.Width != 2 || img.Height != 2 {
		t.Fatalf("dimensions = %dx%d, want 2x2 (from the DDS header)", img.Width, img.Height)
	}
	if _, err := Decode([]byte("not an image at all")); err == nil {
		t.Fatal("expected error for garbage input")
	}
}

func TestDecodeDXT1(t *testing.T) {
	// One 4x4 block: color0 = red (4-color mode), color1 = blue; indices
	// 0,1,2,3 per row.
	red := uint16(0xF800)
	blue := uint16(0x001F)
	texels := make([]byte, 8)
	binary.LittleEndian.PutUint16(texels[0:], red)
	binary.LittleEndian.PutUint16(texels[2:], blue)
	indices := uint32(0)
	for row := 0; row < 4; row++ {
		for col := 0; col < 4; col++ {
			indices |= uint32(col%4) << (2 * (row*4 + col))
		}
	}
	setU32(texels, 4, indices)
	dds := buildDDS(4, 4, fourCCPixelFormat("DXT1"), texels)

	img, err := Decode(dds)
	if err != nil {
		t.Fatal(err)
	}
	if img.Format != "dxt1" {
		t.Fatalf("format = %s", img.Format)
	}
	// Column 0 = color0 (red), column 1 = color1 (blue), column 2 = mix 2:1
	// toward red, column 3 = mix 1:2 toward blue.
	px := img.Pix
	checks := []struct {
		x, y                       int
		wantR, wantG, wantB, wantA uint8
	}{
		{0, 0, 0xFF, 0, 0, 0xFF},
		{1, 0, 0, 0, 0xFF, 0xFF},
		{2, 1, 0xAA, 0, 0x55, 0xFF},
		{3, 2, 0x55, 0, 0xAA, 0xFF},
	}
	for _, c := range checks {
		r, g, b, a := px.At(c.x, c.y).RGBA()
		if uint8(r>>8) != c.wantR || uint8(g>>8) != c.wantG || uint8(b>>8) != c.wantB || uint8(a>>8) != c.wantA {
			t.Errorf("pixel(%d,%d) = %d,%d,%d,%d want %v", c.x, c.y, r>>8, g>>8, b>>8, a>>8, c)
		}
	}
}

func TestDecodeDXT1Transparent(t *testing.T) {
	// 3-color mode (color0 <= color1): index 3 is fully transparent.
	texels := make([]byte, 8)
	binary.LittleEndian.PutUint16(texels[0:], 0x8000) // color0
	binary.LittleEndian.PutUint16(texels[2:], 0xF800) // color1 > color0
	indices := uint32(0x3)                            // first pixel transparent
	setU32(texels, 4, indices)
	dds := buildDDS(4, 4, fourCCPixelFormat("DXT1"), texels)
	img, err := Decode(dds)
	if err != nil {
		t.Fatal(err)
	}
	_, _, _, a := img.Pix.At(0, 0).RGBA()
	if a != 0 {
		t.Fatalf("alpha(0,0) = %d, want 0", a>>8)
	}
}

func TestDecodeDXT5Alpha(t *testing.T) {
	// Alpha values 0 and 255 with indices 0..7: alpha must follow the
	// 8-entry interpolation palette.
	texels := make([]byte, 16)
	texels[0] = 0    // a0
	texels[1] = 0xFF // a1
	// alpha indices: pixel i -> i%8
	var bits uint64
	for i := 0; i < 16; i++ {
		bits |= uint64(i%8) << (3 * i)
	}
	for i := 0; i < 6; i++ {
		texels[2+i] = byte(bits >> (8 * i))
	}
	binary.LittleEndian.PutUint16(texels[8:], 0xF800) // color block: red
	binary.LittleEndian.PutUint16(texels[10:], 0x0000)
	dds := buildDDS(4, 4, fourCCPixelFormat("DXT5"), texels)

	img, err := Decode(dds)
	if err != nil {
		t.Fatal(err)
	}
	if img.Format != "dxt5" {
		t.Fatalf("format = %s", img.Format)
	}
	// a0=0 < a1=255: palette is [a0, a1, (4a0+a1)/5, ..., 0, 255]
	wantAlpha := []uint8{0, 255, 51, 102, 153, 204, 0, 255}
	for _, i := range []int{0, 1, 2, 3, 4, 5, 8, 15} {
		_, _, _, a := img.Pix.At(i%4, i/4).RGBA()
		if uint8(a>>8) != wantAlpha[i%8] {
			t.Errorf("alpha(pixel %d) = %d, want %d", i, a>>8, wantAlpha[i%8])
		}
	}
}

// TestPNGRoundtrip ensures decoded images encode through image/png.
func TestPNGRoundtrip(t *testing.T) {
	texels := make([]byte, 8)
	binary.LittleEndian.PutUint16(texels[0:], 0xF800)
	binary.LittleEndian.PutUint16(texels[2:], 0x001F)
	binary.LittleEndian.PutUint32(texels[4:], 0)
	dds := buildDDS(4, 4, fourCCPixelFormat("DXT1"), texels)
	img, err := Decode(dds)
	if err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img.Pix); err != nil {
		t.Fatal(err)
	}
	decoded, err := png.Decode(bytes.NewReader(buf.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	if b := decoded.Bounds(); b.Dx() != 4 || b.Dy() != 4 {
		t.Fatalf("png bounds = %v", b)
	}
	if _, ok := decoded.(*image.NRGBA); !ok {
		t.Logf("png decoded as %T", decoded)
	}
}
