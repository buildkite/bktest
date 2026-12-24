//go:build unix

package runner

import (
	"time"

	"golang.org/x/sys/unix"
)

// Copies and renames can keep an old modification time, but not an old change time.
func changedSince(path string, start time.Time) bool {
	var file, link unix.Stat_t
	if unix.Stat(path, &file) != nil || unix.Lstat(path, &link) != nil {
		return true
	}
	return time.Unix(file.Ctim.Unix()).After(start) || time.Unix(link.Ctim.Unix()).After(start)
}
