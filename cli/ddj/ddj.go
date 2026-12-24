package ddj

import (
	"encoding/binary"
	"errors"
	"fmt"
	"image"
)

const (
	ddjHeaderSize = 20 // "JMXVDDJ 1000" (12) + size u32 + type u32
	ddsHeaderSize = 128
	maxDimension  = 8192
)

const ddjMagic = "JMXVDDJ 1000"

var errNotDDJ = errors.New("ddj: not a DDJ/DDS image")

type Image struct {
	Width  int
	Height int
	Format string
	Pix    *image.NRGBA
}

// Decode strips an optional 20-byte DDJ wrapper and decodes the DDS main mip level.
func Decode(data []byte) (*Image, error) {
	payload := data
	switch {
	case len(payload) >= ddjHeaderSize && string(payload[:12]) == ddjMagic:
		payload = payload[ddjHeaderSize:]
	case len(payload) >= ddsHeaderSize && string(payload[0:4]) == "DDS ":
	default:
		if len(payload) >= ddjHeaderSize+ddsHeaderSize && string(payload[0:4]) != "DDS " {
			payload = payload[ddjHeaderSize:]
		} else {
			return nil, errNotDDJ
		}
	}
	if len(payload) < ddsHeaderSize || string(payload[0:4]) != "DDS " {
		return nil, errNotDDJ
	}

	height := int(binary.LittleEndian.Uint32(payload[12:]))
	width := int(binary.LittleEndian.Uint32(payload[16:]))
	pitch := binary.LittleEndian.Uint32(payload[20:])
	pfFlags := binary.LittleEndian.Uint32(payload[80:])
	fourCC := string(payload[84:88])
	bitCount := int(binary.LittleEndian.Uint32(payload[88:]))
	rMask := binary.LittleEndian.Uint32(payload[92:])
	gMask := binary.LittleEndian.Uint32(payload[96:])
	bMask := binary.LittleEndian.Uint32(payload[100:])
	aMask := binary.LittleEndian.Uint32(payload[104:])

	if width == 0 || height == 0 {
		return nil, fmt.Errorf("ddj: bad dimensions %dx%d", width, height)
	}
	if width > maxDimension || height > maxDimension {
		return nil, fmt.Errorf("ddj: bad dimensions %dx%d (exceeds %d)", width, height, maxDimension)
	}
	tex := payload[ddsHeaderSize:]

	switch {
	case fourCC == "DXT1":
		img, err := decodeDXT1(tex, width, height)
		return &Image{Width: width, Height: height, Format: "dxt1", Pix: img}, err
	case fourCC == "DXT3" || fourCC == "DXT2":
		img, err := decodeDXT3(tex, width, height)
		return &Image{Width: width, Height: height, Format: "dxt3", Pix: img}, err
	case fourCC == "DXT5" || fourCC == "DXT4":
		img, err := decodeDXT5(tex, width, height)
		return &Image{Width: width, Height: height, Format: "dxt5", Pix: img}, err
	case pfFlags&0x40 != 0 || pfFlags&0x04 != 0: // uncompressed RGB / raw masks
		img, err := decodeUncompressed(tex, width, height, pitch, bitCount, rMask, gMask, bMask, aMask)
		format := "rgb" + fmt.Sprint(bitCount)
		if aMask != 0 {
			format += "a"
		}
		return &Image{Width: width, Height: height, Format: format, Pix: img}, err
	default:
		return nil, fmt.Errorf("ddj: unsupported fourcc %q", fourCC)
	}
}

// decodeUncompressed handles mask-based 16/24/32-bit pixel formats via
// generic channel extraction. DDS pixel values are little-endian.
func decodeUncompressed(data []byte, w, h int, pitch uint32, bitCount int, rMask, gMask, bMask, aMask uint32) (*image.NRGBA, error) {
	if bitCount == 0 || bitCount%8 != 0 || bitCount > 32 {
		return nil, fmt.Errorf("ddj: unsupported bit count %d", bitCount)
	}
	bpp := bitCount / 8
	stride := w * bpp
	if pitch > uint32(stride) {
		stride = int(pitch) // header-declared row padding
	}
	if len(data) < stride*h {
		return nil, fmt.Errorf("ddj: truncated uncompressed data (%d bytes, need %d)", len(data), stride*h)
	}

	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		row := data[y*stride:]
		out := img.Pix[y*img.Stride:]
		for x := 0; x < w; x++ {
			px := row[x*bpp : x*bpp+bpp]
			var v uint32
			for i := 0; i < bpp; i++ {
				v |= uint32(px[i]) << (8 * i)
			}
			o := x * 4
			out[o+0] = extractChannel(v, rMask)
			out[o+1] = extractChannel(v, gMask)
			out[o+2] = extractChannel(v, bMask)
			out[o+3] = 0xFF
			if aMask != 0 {
				out[o+3] = extractChannel(v, aMask)
			}
		}
	}
	return img, nil
}

func extractChannel(v, mask uint32) uint8 {
	if mask == 0 {
		return 0
	}
	shift := 0
	for m := mask; m&1 == 0; m >>= 1 {
		shift++
	}
	bits := 0
	for m := mask >> shift; m&1 == 1; m >>= 1 {
		bits++
	}
	val := uint32(v>>shift) & (uint32(1)<<bits - 1)
	if bits < 8 {
		val = val * 0xFF / (uint32(1)<<bits - 1)
	}
	return uint8(val)
}

// decodeDXT1 decodes BC1 blocks: 8 bytes per 4x4 block (2 RGB565 colors +
// 16 2-bit indices). When color0 <= color1 the palette is 3 colors + a
// transparent slot; otherwise a 4-color interpolation.
func decodeDXT1(data []byte, w, h int) (*image.NRGBA, error) {
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	blocksWide := (w + 3) / 4
	blocksHigh := (h + 3) / 4
	if len(data) < 8*blocksWide*blocksHigh {
		return nil, fmt.Errorf("ddj: truncated DXT1 data (%d bytes, need %d)", len(data), 8*blocksWide*blocksHigh)
	}

	var palette [4][4]uint8
	for by := 0; by < blocksHigh; by++ {
		for bx := 0; bx < blocksWide; bx++ {
			block := data[(by*blocksWide+bx)*8:]
			c0 := binary.LittleEndian.Uint16(block[0:])
			c1 := binary.LittleEndian.Uint16(block[2:])
			palette[0] = rgb565(c0)
			palette[1] = rgb565(c1)
			palette[2] = mix(palette[0], palette[1], 2, 1)
			if c0 > c1 {
				palette[3] = mix(palette[0], palette[1], 1, 2)
			} else {
				palette[3] = [4]uint8{} // transparent slot
			}
			indices := binary.LittleEndian.Uint32(block[4:])
			writeBlock(img, bx, by, w, h, func(i int) [4]uint8 {
				return palette[(indices>>(2*i))&0x3]
			})
		}
	}
	return img, nil
}

// decodeDXT3 decodes BC2 blocks: 16 bytes per 4x4 block (8 bytes of 4-bit
// alphas, then an 8-byte color block in 4-color mode).
func decodeDXT3(data []byte, w, h int) (*image.NRGBA, error) {
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	blocksWide := (w + 3) / 4
	blocksHigh := (h + 3) / 4
	if len(data) < 16*blocksWide*blocksHigh {
		return nil, fmt.Errorf("ddj: truncated DXT3 data (%d bytes, need %d)", len(data), 16*blocksWide*blocksHigh)
	}

	for by := 0; by < blocksHigh; by++ {
		for bx := 0; bx < blocksWide; bx++ {
			block := data[(by*blocksWide+bx)*16:]
			alphaRow := binary.LittleEndian.Uint64(block[0:])
			palette, indices := colorPalette(block[8:], true)
			writeBlock(img, bx, by, w, h, func(i int) [4]uint8 {
				px := palette[(indices>>(2*i))&0x3]
				px[3] = uint8((alphaRow>>(4*i))&0xF) * 0x11
				return px
			})
		}
	}
	return img, nil
}

// decodeDXT5 decodes BC3 blocks: 16 bytes per 4x4 block (2 alpha values +
// 16 3-bit alpha indices, then an 8-byte color block in 4-color mode).
func decodeDXT5(data []byte, w, h int) (*image.NRGBA, error) {
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	blocksWide := (w + 3) / 4
	blocksHigh := (h + 3) / 4
	if len(data) < 16*blocksWide*blocksHigh {
		return nil, fmt.Errorf("ddj: truncated DXT5 data (%d bytes, need %d)", len(data), 16*blocksWide*blocksHigh)
	}

	for by := 0; by < blocksHigh; by++ {
		for bx := 0; bx < blocksWide; bx++ {
			block := data[(by*blocksWide+bx)*16:]
			a0, a1 := int(block[0]), int(block[1])
			var alpha [8]uint8
			alpha[0], alpha[1] = uint8(a0), uint8(a1)
			if a0 > a1 {
				for i := 0; i < 6; i++ {
					alpha[2+i] = uint8(((6-i)*a0 + (1+i)*a1) / 7)
				}
			} else {
				alpha[2] = uint8((4*a0 + 1*a1) / 5)
				alpha[3] = uint8((3*a0 + 2*a1) / 5)
				alpha[4] = uint8((2*a0 + 3*a1) / 5)
				alpha[5] = uint8((1*a0 + 4*a1) / 5)
				alpha[6] = 0
				alpha[7] = 0xFF
			}
			var alphaBits uint64
			for i := 0; i < 6; i++ {
				alphaBits |= uint64(block[2+i]) << (8 * i)
			}
			palette, indices := colorPalette(block[8:], true)
			writeBlock(img, bx, by, w, h, func(i int) [4]uint8 {
				px := palette[(indices>>(2*i))&0x3]
				px[3] = alpha[(alphaBits>>(3*i))&0x7]
				return px
			})
		}
	}
	return img, nil
}

// colorPalette builds the 4-color palette of an 8-byte DXT color block. In
// DXT3/DXT5 the interpolated 4th color is always used; DXT1 without the
// 3-color + transparent mode is only valid when color0 > color1.
func colorPalette(block []byte, fourColor bool) ([4][4]uint8, uint32) {
	var palette [4][4]uint8
	c0 := binary.LittleEndian.Uint16(block[0:])
	c1 := binary.LittleEndian.Uint16(block[2:])
	palette[0] = rgb565(c0)
	palette[1] = rgb565(c1)
	palette[2] = mix(palette[0], palette[1], 2, 1)
	if fourColor || c0 > c1 {
		palette[3] = mix(palette[0], palette[1], 1, 2)
	} else {
		palette[3] = [4]uint8{} // transparent slot
	}
	return palette, binary.LittleEndian.Uint32(block[4:])
}

func writeBlock(img *image.NRGBA, bx, by, w, h int, pixel func(i int) [4]uint8) {
	for py := 0; py < 4; py++ {
		y := by*4 + py
		if y >= h {
			return
		}
		for px := 0; px < 4; px++ {
			x := bx*4 + px
			if x >= w {
				break
			}
			c := pixel(py*4 + px)
			o := y*img.Stride + x*4
			img.Pix[o+0], img.Pix[o+1], img.Pix[o+2], img.Pix[o+3] = c[0], c[1], c[2], c[3]
		}
	}
}

func rgb565(v uint16) [4]uint8 {
	scale := func(val uint32, max uint32) uint8 {
		return uint8(val * 0xFF / max)
	}
	return [4]uint8{
		scale(uint32(v>>11)&0x1F, 0x1F),
		scale(uint32(v>>5)&0x3F, 0x3F),
		scale(uint32(v)&0x1F, 0x1F),
		0xFF,
	}
}

func mix(a, b [4]uint8, wa, wb int) [4]uint8 {
	mix := func(x, y uint8) uint8 {
		return uint8((int(x)*wa + int(y)*wb) / 3)
	}
	return [4]uint8{mix(a[0], b[0]), mix(a[1], b[1]), mix(a[2], b[2]), 0xFF}
}
