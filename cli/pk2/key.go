package pk2

// SilkroadBaseKey is the base key shipped with every Silkroad client; the
// effective Blowfish key is the ASCII password XORed with these bytes.
var SilkroadBaseKey = [...]byte{
	0x03, 0xF8, 0xE4, 0x44, 0x88, 0x99, 0x3F, 0x64, 0xFE, 0x35,
}

// DefaultPassword is the PK2 password used by most clients.
const DefaultPassword = "169841"

// blowfishChecksum is the plaintext whose Blowfish encryption must match the
// 16-byte checksum stored in the archive header when the right key is used.
const blowfishChecksum = "Joymax Pak File"

// DeriveKey computes the Blowfish key for a PK2 archive from password and base
// key.
func DeriveKey(password string, baseKey []byte) []byte {
	a := []byte(password)
	n := len(a)
	if n > 56 {
		n = 56
	}
	key := make([]byte, n)
	for i := 0; i < n; i++ {
		key[i] = a[i] ^ baseKey[i%len(baseKey)]
	}
	return key
}

// keyMatchesChecksum reports whether the derived key reproduces the archive
// header checksum (first 3 bytes are compared).
func keyMatchesChecksum(bf *cipher, headerChecksum []byte) bool {
	plain := []byte(blowfishChecksum) // exactly 16 bytes = 2 blocks
	enc := make([]byte, len(plain))
	bf.encryptECB(enc, plain)
	return enc[0] == headerChecksum[0] && enc[1] == headerChecksum[1] && enc[2] == headerChecksum[2]
}
