package workspace

import (
	"bytes"
	"encoding/binary"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
	"unsafe"
)

const (
	encodingUTF8    = "utf-8"
	encodingUTF8BOM = "utf-8-bom"
	encodingUTF16LE = "utf-16le"
	encodingUTF16BE = "utf-16be"
	encodingLatin1  = "iso-8859-1"
	encodingBinary  = "binary"
	lineEndingLF    = "lf"
	lineEndingCRLF  = "crlf"
	lineEndingCR    = "cr"
)

type decodedText struct {
	Content    string
	Encoding   string
	LineEnding string
	Binary     bool
}

func decodeText(data []byte) (decodedText, error) {
	lineEnding := detectLineEnding(data)
	switch {
	case bytes.HasPrefix(data, []byte{0xEF, 0xBB, 0xBF}):
		payload := data[3:]
		if !utf8.Valid(payload) {
			return decodedText{Encoding: encodingBinary, LineEnding: lineEnding, Binary: true}, nil
		}
		return decodedText{
			Content: immutableString(payload), Encoding: encodingUTF8BOM,
			LineEnding: lineEnding,
		}, nil
	case bytes.HasPrefix(data, []byte{0xFF, 0xFE}):
		content, ok := decodeUTF16(data[2:], binary.LittleEndian)
		if !ok {
			return decodedText{Encoding: encodingBinary, LineEnding: lineEnding, Binary: true}, nil
		}
		return decodedText{
			Content: content, Encoding: encodingUTF16LE,
			LineEnding: detectLineEnding([]byte(content)),
		}, nil
	case bytes.HasPrefix(data, []byte{0xFE, 0xFF}):
		content, ok := decodeUTF16(data[2:], binary.BigEndian)
		if !ok {
			return decodedText{Encoding: encodingBinary, LineEnding: lineEnding, Binary: true}, nil
		}
		return decodedText{
			Content: content, Encoding: encodingUTF16BE,
			LineEnding: detectLineEnding([]byte(content)),
		}, nil
	}

	if looksBinary(data) {
		return decodedText{Encoding: encodingBinary, LineEnding: lineEnding, Binary: true}, nil
	}
	if utf8.Valid(data) {
		return decodedText{
			Content: immutableString(data), Encoding: encodingUTF8,
			LineEnding: lineEnding,
		}, nil
	}
	// Latin-1 is lossless for arbitrary non-NUL legacy text and avoids silently
	// changing unchanged bytes when the document is saved.
	var content strings.Builder
	content.Grow(len(data))
	for _, value := range data {
		content.WriteRune(rune(value))
	}
	return decodedText{
		Content: content.String(), Encoding: encodingLatin1,
		LineEnding: lineEnding,
	}, nil
}

func encodeText(content string, format TextFormat) ([]byte, error) {
	content = normalizeLineEndings(content)
	if format.LineEnding == lineEndingCRLF {
		content = strings.ReplaceAll(content, "\n", "\r\n")
	} else if format.LineEnding == lineEndingCR {
		content = strings.ReplaceAll(content, "\n", "\r")
	}
	switch normalizeEncoding(format.Encoding) {
	case encodingUTF8:
		return []byte(content), nil
	case encodingUTF8BOM:
		return append([]byte{0xEF, 0xBB, 0xBF}, []byte(content)...), nil
	case encodingUTF16LE:
		return encodeUTF16(content, binary.LittleEndian), nil
	case encodingUTF16BE:
		return encodeUTF16(content, binary.BigEndian), nil
	case encodingLatin1:
		result := make([]byte, 0, len(content))
		for _, value := range content {
			if value > 0xFF {
				return nil, ErrUnsupportedEncoding
			}
			result = append(result, byte(value))
		}
		return result, nil
	default:
		return nil, ErrUnsupportedEncoding
	}
}

func decodeUTF16(data []byte, order binary.ByteOrder) (string, bool) {
	if len(data)%2 != 0 {
		return "", false
	}
	values := make([]uint16, len(data)/2)
	for index := range values {
		values[index] = order.Uint16(data[index*2:])
	}
	return string(utf16.Decode(values)), true
}

func encodeUTF16(content string, order binary.ByteOrder) []byte {
	values := utf16.Encode([]rune(content))
	result := make([]byte, 2+len(values)*2)
	if order == binary.LittleEndian {
		result[0], result[1] = 0xFF, 0xFE
	} else {
		result[0], result[1] = 0xFE, 0xFF
	}
	for index, value := range values {
		order.PutUint16(result[2+index*2:], value)
	}
	return result
}

func normalizeLineEndings(value string) string {
	if !strings.ContainsRune(value, '\r') {
		return value
	}
	value = strings.ReplaceAll(value, "\r\n", "\n")
	return strings.ReplaceAll(value, "\r", "\n")
}

// Read calls own this byte slice and never mutate it after decoding. Keeping
// the immutable string view avoids a full-file copy for multi-megabyte UTF-8
// documents while retaining normal Go string lifetime and bounds safety.
func immutableString(data []byte) string {
	if len(data) == 0 {
		return ""
	}
	return unsafe.String(unsafe.SliceData(data), len(data))
}

func detectLineEnding(data []byte) string {
	crlf, lf, cr := 0, 0, 0
	for position := 0; position < len(data); position++ {
		switch data[position] {
		case '\r':
			if position+1 < len(data) && data[position+1] == '\n' {
				crlf++
				position++
			} else {
				cr++
			}
		case '\n':
			lf++
		}
	}
	if crlf >= lf && crlf >= cr && crlf > 0 {
		return lineEndingCRLF
	}
	if cr > lf && cr > crlf {
		return lineEndingCR
	}
	return lineEndingLF
}

func looksBinary(data []byte) bool {
	if len(data) == 0 {
		return false
	}
	control := 0
	for _, value := range data {
		if value == 0 {
			return true
		}
		if value < 0x20 && value != '\n' && value != '\r' && value != '\t' {
			control++
		}
	}
	return control*10 > len(data)*3
}

func normalizeEncoding(value string) string {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "", "utf8", "utf-8":
		return encodingUTF8
	case "utf-8-sig", "utf8-bom", "utf-8-bom", "utf-8 bom":
		return encodingUTF8BOM
	case "utf16le", "utf-16le", "utf-16-le":
		return encodingUTF16LE
	case "utf16be", "utf-16be", "utf-16-be":
		return encodingUTF16BE
	case "latin1", "iso-8859-1", "iso8859-1":
		return encodingLatin1
	case encodingBinary:
		return encodingBinary
	default:
		return strings.ToLower(strings.TrimSpace(value))
	}
}

func normalizeLineEnding(value string) string {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "crlf", "cr-lf", "windows":
		return lineEndingCRLF
	case "cr", "mac":
		return lineEndingCR
	default:
		return lineEndingLF
	}
}
