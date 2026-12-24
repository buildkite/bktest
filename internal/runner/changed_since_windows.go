package runner

import (
	"os"
	"time"
)

func changedSince(path string, start time.Time) bool {
	info, err := os.Stat(path)
	return err != nil || info.ModTime().After(start)
}
