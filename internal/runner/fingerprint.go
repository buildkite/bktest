package runner

import (
	"bytes"
	"crypto/sha1" // #nosec G505 -- Git's SHA-1 object format.
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode"
	"unicode/utf8"

	"drjosh.dev/zzglob"
	"github.com/buildkite/bktest/v3/internal/debug"
)

var jobInputs = []string{"runtime:node", "runtime:platform", "run:cwd", "run:command"}

var globalEnvName = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)

// FingerprintDependencies evaluates repository-relative keys for a new build.
// Missing answers must count as changed, never as matching an absent file.
// command is the configured test and retry commands.
func FingerprintDependencies(root, command string, keys []string) map[string]string {
	s := newSnapshot(root, command)
	defer s.close()
	return s.values(keys)
}

func (s *snapshot) values(keys []string) map[string]string {
	values := make(map[string]string, len(keys))
	if s.repo == nil {
		return values
	}
	for _, key := range keys {
		if value := s.lookup(key); value != "" {
			values[key] = value
		}
	}
	return values
}

// Cache each key, including failed lookups, across receipts in one build.
type snapshot struct {
	root      string
	repo      *os.Root
	command   string
	started   time.Time // Set after a test run, when a later change hides what the tests read.
	cache     map[string]string
	realDirs  map[string]string
	links     map[string]bool
	globalEnv []string
	globFS    *globFilesystem
	globPaths func() ([]string, error)
	sources   sources
}

func newSnapshot(root, command string) *snapshot {
	if real, err := filepath.EvalSymlinks(root); err == nil {
		root = real
	}
	repo, _ := os.OpenRoot(root) // An unavailable checkout yields no answers.
	globalEnv := strings.FieldsFunc(os.Getenv("BUILDKITE_TEST_ENGINE_DEPENDENCY_GLOBAL_ENV"), func(r rune) bool {
		return r == ',' || unicode.IsSpace(r)
	})
	s := &snapshot{
		root: root, repo: repo, command: command, globalEnv: globalEnv,
		cache: make(map[string]string), realDirs: make(map[string]string), links: make(map[string]bool),
		sources: sources{modules: make(map[string]importedFiles), projects: make(map[string]importedFiles)},
	}
	if repo != nil {
		s.globFS = &globFilesystem{repo.FS(), make(map[string]globDirectory)}
	}
	s.globPaths = sync.OnceValues(func() ([]string, error) {
		paths, err := s.walkGlob(zzglob.MustParse("**"), true)
		slices.Sort(paths)
		return paths, err
	})
	return s
}

func (s *snapshot) close() {
	if s.repo != nil {
		_ = s.repo.Close()
	}
}

func (s *snapshot) lookup(key string) string {
	if value, ok := s.cache[key]; ok {
		return value
	}
	value := s.fingerprint(key)
	s.cache[key] = value
	return value
}

func (s *snapshot) fingerprint(key string) string {
	switch key {
	case "runtime:node":
		version, err := exec.Command("node", "-p", "process.versions.node").Output()
		if err != nil {
			return ""
		}
		return strings.TrimSpace(string(version))
	case "runtime:platform":
		return runtime.GOOS + "-" + runtime.GOARCH
	case "run:cwd":
		// Packages in one suite can have tests with the same relative path.
		cwd, err := realWorkingDirectory()
		if err != nil {
			return ""
		}
		dir, err := filepath.Rel(s.root, cwd)
		if err != nil {
			return ""
		}
		return textID(filepath.ToSlash(dir))
	case "run:command":
		return textID(s.command)
	}
	kind, name, ok := strings.Cut(key, ":")
	if kind == "env" && ok {
		// Planning keys come from the server; only hash names the job opted into.
		if !slices.Contains(s.globalEnv, name) || !globalEnvName.MatchString(name) {
			return ""
		}
		value, set := os.LookupEnv(name)
		if !set {
			return "absent"
		}
		digest := sha256.Sum256([]byte(value))
		// Keep the width of other fingerprints for the server's insert-size estimate.
		return fmt.Sprintf("%x", digest[:sha1.Size])
	}
	if !ok || !fs.ValidPath(name) || strings.ContainsRune(name, 0) {
		return ""
	}
	switch kind {
	case "file":
		value, attributes := s.file(name)
		if value == "" || attributes == "" {
			return value
		}
		return textID(value + attributes)
	case "dir":
		entries, err := fs.ReadDir(s.repo.FS(), name)
		if errors.Is(err, fs.ErrNotExist) {
			return "absent"
		}
		if err != nil {
			return ""
		}
		if info, err := fs.Stat(s.repo.FS(), name); err != nil || s.changed(name, info) || s.linkChanged(name) {
			return ""
		}
		// ReadDir sorts immediate entries by name.
		var listing bytes.Buffer
		for _, entry := range entries {
			if strings.Contains(entry.Name(), "\n") {
				return "" // It would look like two entries.
			}
			listing.WriteString(entry.Name())
			// Tests can list entries with their types. No name contains a slash.
			switch {
			case entry.IsDir():
				listing.WriteByte('/')
			case entry.Type()&fs.ModeSymlink != 0:
				listing.WriteString("/@")
			}
			listing.WriteByte('\n')
		}
		return gitBlobID(&listing, int64(listing.Len()))
	case "glob":
		id, _ := s.glob(name)
		return id
	case "glob-content":
		id, matches := s.glob(name)
		if id == "" {
			return ""
		}
		var listing strings.Builder
		for _, match := range matches {
			id := s.lookup("file:" + match)
			if id == "" {
				return ""
			}
			fmt.Fprintf(&listing, "%s\x00%s\n", match, id)
		}
		return gitBlobID(strings.NewReader(listing.String()), int64(listing.Len()))
	default:
		return ""
	}
}

// file returns a file's content ID, and what else a test can observe about it:
// where its symlinks lead, and its owner's permissions.
func (s *snapshot) file(name string) (value, attributes string) {
	if real := s.realPath(name); real != name {
		attributes = "\x00link:" + real
	}
	if target, err := s.repo.Readlink(name); err == nil && !filepath.IsAbs(target) {
		attributes += "\x00target:" + target
	}
	info, err := fs.Stat(s.repo.FS(), name)
	switch {
	case s.linkChanged(name):
		return "", ""
	case errors.Is(err, fs.ErrNotExist):
		if _, err := s.repo.Lstat(name); err != nil {
			attributes = ""
		}
		return "absent", attributes
	case err != nil:
		return "", ""
	case info.IsDir():
		return "directory", attributes
	case !info.Mode().IsRegular() || s.changed(name, info):
		return "", ""
	}
	if owner := info.Mode() & 0o700; owner != 0o600 {
		attributes += "\x00" + owner.String()
	}
	file, err := s.repo.Open(name)
	if err != nil {
		return "", ""
	}
	defer file.Close()
	return gitBlobID(file, info.Size()), attributes
}

// changed reports whether name was written after the tests started, so its
// current contents may not be what a test read.
func (s *snapshot) changed(name string, info fs.FileInfo) bool {
	return !s.started.IsZero() && changeTime(filepath.Join(s.root, name), info).After(s.started)
}

// linkChanged reports whether a symlink in name was written after the tests started.
func (s *snapshot) linkChanged(name string) bool {
	if s.started.IsZero() || name == "." {
		return false
	}
	changed, ok := s.links[name]
	if !ok {
		info, err := s.repo.Lstat(name)
		changed = s.linkChanged(path.Dir(name)) || err == nil && info.Mode()&fs.ModeSymlink != 0 && s.changed(name, info)
		s.links[name] = changed
	}
	return changed
}

// realPath resolves the symlinks in a repository path. It returns the path
// itself when it can't, or when the target is outside the checkout.
func (s *snapshot) realPath(name string) string {
	dir, base := path.Split(name)
	real, ok := s.realDirs[dir]
	if !ok {
		real, _ = filepath.EvalSymlinks(filepath.Join(s.root, dir))
		s.realDirs[dir] = real
	}
	if real == "" {
		return name
	}
	target := filepath.Join(real, base)
	if info, err := os.Lstat(target); err == nil && info.Mode()&fs.ModeSymlink != 0 {
		if target, err = filepath.EvalSymlinks(target); err != nil {
			return name
		}
	}
	rel, err := filepath.Rel(s.root, target)
	if err != nil || !filepath.IsLocal(rel) {
		return name
	}
	return filepath.ToSlash(rel)
}

// workingDir returns the working directory's repository path.
func (s *snapshot) workingDir() string {
	if cwd, err := realWorkingDirectory(); err == nil {
		if rel, err := filepath.Rel(s.root, cwd); err == nil && filepath.IsLocal(rel) {
			return filepath.ToSlash(rel)
		}
	}
	return "."
}

// parents returns a repository directory and its parents up to the checkout root.
func parents(dir string) []string {
	dirs := []string{dir}
	for ; dir != "."; dirs = append(dirs, dir) {
		dir = path.Dir(dir)
	}
	return dirs
}

// Jest reports real paths, but Go prefers $PWD, which can hold a symlink.
func realWorkingDirectory() (string, error) {
	cwd, err := os.Getwd()
	if err != nil {
		return "", err
	}
	return filepath.EvalSymlinks(cwd)
}

func textID(text string) string {
	return gitBlobID(strings.NewReader(text), int64(len(text)))
}

// Match git hash-object --stdin even for generated files and checkouts without Git.
func gitBlobID(input io.Reader, size int64) string {
	h := sha1.New() // #nosec G401 -- Git blob identity, not authentication.
	if _, err := fmt.Fprintf(h, "blob %d\x00", size); err != nil {
		return ""
	}
	if n, err := io.Copy(h, input); err != nil || n != size {
		return ""
	}
	return fmt.Sprintf("%x", h.Sum(nil))
}

// Keep pattern-specific walk roots and errors without rereading directories.
type globFilesystem struct {
	fs.FS
	dirs map[string]globDirectory
}

type globDirectory struct {
	entries []fs.DirEntry
	err     error
}

func (g *globFilesystem) Stat(name string) (fs.FileInfo, error) {
	return fs.Stat(g.FS, name)
}

func (g *globFilesystem) ReadDir(name string) ([]fs.DirEntry, error) {
	dir, ok := g.dirs[name]
	if !ok {
		dir.entries, dir.err = fs.ReadDir(g.FS, name)
		g.dirs[name] = dir
	}
	return dir.entries, dir.err
}

// Return the matches too so global config files can be hashed without a second walk.
func (s *snapshot) glob(pattern string) (string, []string) {
	// The recorder uses forward slashes and backslash escapes on every OS.
	p, err := zzglob.Parse(pattern, zzglob.ExpandTilde(false), zzglob.WithSwapSlashes(false), zzglob.AllowEscaping(true))
	if err != nil {
		return "", nil
	}
	const globSpecial = `*?[]{}\,`
	folder, rest, recursive := strings.Cut(pattern, "/**/")
	if suffix, ok := strings.CutPrefix(pattern, "**/"); ok {
		folder, rest, recursive = "", suffix, true
	}
	var matches []string
	if recursive && !strings.ContainsAny(folder, globSpecial) {
		var paths []string
		paths, err = s.globPaths()
		prefix := ""
		if folder != "" {
			prefix = folder + "/"
			start, _ := slices.BinarySearch(paths, prefix)
			paths = paths[start:]
		}
		if prefix != "" && (err != nil || len(paths) == 0 || !strings.HasPrefix(paths[0], prefix)) {
			// A scoped walk ignores unrelated errors and can resolve differently spelled roots.
			matches, err = s.walkGlob(p, true)
		} else {
			// Skip paths without the initial ASCII literal before running the matcher.
			literal := rest
			if i := strings.IndexFunc(rest, func(r rune) bool { return r >= utf8.RuneSelf || strings.ContainsRune(globSpecial, r) }); i >= 0 {
				literal = rest[:i]
			}
			for _, path := range paths {
				if !strings.HasPrefix(path, prefix) {
					break
				}
				if strings.Contains(path[len(prefix):], literal) && p.Match(path) {
					matches = append(matches, path)
				}
			}
		}
	} else {
		matches, err = s.walkGlob(p, recursive)
	}
	if err != nil {
		return "", nil
	}
	slices.Sort(matches)
	matches = slices.Compact(matches)
	var listing bytes.Buffer
	for _, match := range matches {
		if strings.Contains(match, "\n") {
			return "", nil
		}
		listing.WriteString(match)
		// A module resolves its own imports from its real path.
		if real := s.realPath(match); real != match {
			listing.WriteString("\x00" + real)
		}
		listing.WriteByte('\n')
	}
	return gitBlobID(&listing, int64(listing.Len())), matches
}

func (s *snapshot) walkGlob(p *zzglob.Pattern, skipUnreadable bool) ([]string, error) {
	var matches []string
	var root string
	err := p.Glob(func(path string, entry fs.DirEntry, err error) error {
		if root == "" {
			root = path
		}
		if errors.Is(err, fs.ErrNotExist) {
			// A missing search root has no matches.
			return nil
		}
		// Module lookups can resolve through unreadable entries, and symlink loops can multiply the walk.
		if err != nil && (!skipUnreadable || path == root || entry == nil || errors.Is(err, syscall.ELOOP)) {
			debug.Printf("Stopping dependency glob walk at %q: %v", path, err)
			return err
		}
		// A literal pattern prefix can start the walk inside an excluded tree.
		for part := range strings.SplitSeq(path, "/") {
			if part == ".git" || part == "node_modules" {
				if entry.IsDir() {
					return fs.SkipDir
				}
				return nil
			}
		}
		if err != nil {
			debug.Printf("Skipping unreadable dependency glob entry %q: %v", path, err)
			if p.Match(path) {
				matches = append(matches, path)
			}
			if entry.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if entry.Type()&fs.ModeSymlink != 0 {
			if info, err := s.repo.Stat(path); err == nil && info.IsDir() {
				return nil // zzglob descends into the target separately.
			}
		}
		if !entry.IsDir() && p.Match(path) {
			matches = append(matches, path)
		}
		return nil
	}, zzglob.WithFilesystem(s.globFS), zzglob.TranslateSlashes(false), zzglob.WalkIntermediateDirs(true))
	if err != nil {
		return nil, err
	}
	return matches, nil
}
