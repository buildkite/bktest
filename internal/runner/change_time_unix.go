//go:build unix

package runner

import (
	"io/fs"
	"time"

	"golang.org/x/sys/unix"
)

// Renames and copies can keep an old modification time, but not an old change time.
func changeTime(path string, info fs.FileInfo) time.Time {
	read := unix.Stat
	if info.Mode()&fs.ModeSymlink != 0 {
		read = unix.Lstat
	}
	var stat unix.Stat_t
	if read(path, &stat) != nil {
		return info.ModTime()
	}
	return time.Unix(stat.Ctim.Unix())
}
