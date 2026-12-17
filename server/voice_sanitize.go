package main

import (
	"regexp"
	"strings"
)

// Mirrors whisper's internal/speech.Sanitize byte-for-byte. The same fixture
// must hold on the computer bridge, in the browser and in the daemon proxy.
var voiceCodeBlockRe = regexp.MustCompile("(?s)```.*?```")

func sanitizeForSpeech(markdown string) string {
	cleaned := voiceCodeBlockRe.ReplaceAllString(markdown, " Code block omitted. ")
	cleaned = strings.NewReplacer("*", "", "#", "", "`", "", "_", "").Replace(cleaned)
	return strings.TrimSpace(cleaned)
}
