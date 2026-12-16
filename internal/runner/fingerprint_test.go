package runner

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestFingerprintDependencies(t *testing.T) {
	root := t.TempDir()
	t.Chdir(root)
	require.NoError(t, os.MkdirAll("src/a", 0755))
	require.NoError(t, os.WriteFile("src/a.js", []byte("abc"), 0644))
	require.NoError(t, os.WriteFile("src/a/b.js", nil, 0644))
	const empty = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
	const glob = "glob:src/**/*.js"
	keys := []string{glob, "file:src/a/b.js", "file:src/new.js", "dir:src", "dir:missing", "glob:missing/**"}
	before := FingerprintDependencies(root, keys)
	// a.js sorts before a/b.js, opposite to directory walk order.
	require.Equal(t, map[string]string{
		glob:              "86e73c1154aa83971a8277d94089956d9b2ae9d685ac08b753f1d78bea071948",
		"dir:src":         "ba631b57eb84657045c1ab0cec4c61d9fa88f5c3a01c6f02dce9b34b153c2ff1",
		"file:src/a/b.js": empty,
		"file:src/new.js": "absent",
		"dir:missing":     "absent",
		"glob:missing/**": empty,
	}, before)
	for _, dir := range []string{"src/a/node_modules", "src/a/.git"} {
		require.NoError(t, os.Mkdir(dir, 0755))
		require.NoError(t, os.WriteFile(dir+"/ignored.js", nil, 0644))
	}
	assert.Equal(t, before, FingerprintDependencies(root, keys))
	require.NoError(t, os.WriteFile("src/a/b.js", []byte("changed"), 0644))
	after := FingerprintDependencies(root, keys)
	assert.NotEmpty(t, after[glob])
	assert.NotEqual(t, before[glob], after[glob])
	assert.Equal(t, before["dir:src"], after["dir:src"])
	require.NoError(t, os.Rename("src/a.js", "src/new.js"))
	renamed := FingerprintDependencies(root, keys)
	assert.NotEqual(t, after[glob], renamed[glob])
	assert.NotEqual(t, after["dir:src"], renamed["dir:src"])
	assert.Equal(t, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", renamed["file:src/new.js"])
}

func TestFingerprintUnavailableInputs(t *testing.T) {
	root := t.TempDir()
	t.Chdir(root)
	t.Setenv("PATH", "")
	require.NoError(t, os.WriteFile("labels", []byte("{\"save\":\"Save\"}\n"), 0644))
	require.NoError(t, os.Symlink("labels", "alias"))
	require.NoError(t, os.Symlink("missing", "broken"))
	require.NoError(t, os.Symlink("../outside", "escape"))
	got := FingerprintDependencies(root, []string{
		"file:alias", "file:broken", "file:escape", "glob:esc*", "file:../outside", "file:/absolute",
		"dir:labels", "file:.", "glob:[abc", "runtime:node", "runtime:unknown", "env:PATH",
	})
	assert.Equal(t, map[string]string{
		"file:alias":  "38895e01358f87cef5dee1d0c3d01764c6dd1ba7b182ba61bf89c97e3718c3b8",
		"file:broken": "absent",
	}, got)
}

func TestFingerprintSharedFile(t *testing.T) {
	root := t.TempDir()
	file := filepath.Join(root, "shared.js")
	require.NoError(t, os.WriteFile(file, nil, 0644))
	s := newSnapshot(root)
	defer s.close()
	first := s.lookup("glob:*.js")
	require.NotEmpty(t, first)
	require.NoError(t, os.WriteFile(file, []byte("changed"), 0644))
	assert.Equal(t, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", s.lookup("file:shared.js"))
	assert.Equal(t, first, s.lookup("glob:shared{,.*}"))
}

func TestFingerprintJestPaths(t *testing.T) {
	parent := t.TempDir()
	root := filepath.Join(parent, "[repo]")
	require.NoError(t, os.Mkdir(root, 0755))
	file := filepath.Join(root, "[slug].js")
	require.NoError(t, os.WriteFile(file, nil, 0644))
	pattern := filepath.ToSlash(parent) + `/\[repo\]/\[slug\]{,.*}`
	r := RunResult{Dependencies: map[string]*DependencyReceipt{
		file:      {Selector: "[slug].js", full: true, Files: []string{file}, Globs: []string{pattern}, Dirs: []string{root}},
		"outside": {Selector: "outside", full: true, Files: []string{root + "-other/test.js"}},
	}}
	got := r.FingerprintJestDependencies(root)
	inside := got["[slug].js"]
	assert.Empty(t, inside.IncompleteReasons())
	assert.Contains(t, inside.Fingerprints, "dir:.")
	assert.Contains(t, inside.Fingerprints, "file:[slug].js")
	match := inside.Fingerprints[`glob:\[slug\]{,.*}`]
	require.NotEmpty(t, match)
	assert.NotEqual(t, inside.Fingerprints["file:[slug].js"], match)
	outside := got["outside"]
	assert.Equal(t, []string{"unreadable_dependency"}, outside.IncompleteReasons())
	assert.Len(t, outside.Fingerprints, 1) // Only the shared runtime.
}
