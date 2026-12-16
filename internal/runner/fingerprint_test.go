package runner

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const emptyBlob = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391" // git hash-object --stdin </dev/null

func TestFingerprintDependencies(t *testing.T) {
	root := t.TempDir()
	t.Chdir(root)
	require.NoError(t, os.MkdirAll("src/a", 0755))
	require.NoError(t, os.WriteFile("src/a.js", []byte("abc"), 0644))
	require.NoError(t, os.WriteFile("src/a/b.js", nil, 0644))
	const glob = "glob:src/**/*.js"
	keys := []string{glob, "file:src/a/b.js", "file:src/new.js", "dir:src", "dir:missing", "glob:missing/**"}
	before := FingerprintDependencies(root, keys)
	// a.js sorts before a/b.js, opposite to directory walk order.
	require.Equal(t, map[string]string{
		glob:              "f82f940d8e6872e929db9906a14a033d9a08ce9b",
		"dir:src":         "012d10b3ce8830fb45c752b95e44170dcda390cb",
		"file:src/a/b.js": emptyBlob,
		"file:src/new.js": "absent",
		"dir:missing":     "absent",
		"glob:missing/**": emptyBlob,
	}, before)
	for _, dir := range []string{"src/a/node_modules", "src/a/.git"} {
		require.NoError(t, os.Mkdir(dir, 0755))
		require.NoError(t, os.WriteFile(dir+"/ignored.js", nil, 0644))
	}
	assert.Equal(t, before, FingerprintDependencies(root, keys))
	require.NoError(t, os.WriteFile("src/a/b.js", []byte("changed"), 0644))
	after := FingerprintDependencies(root, keys)
	assert.NotEqual(t, before["file:src/a/b.js"], after["file:src/a/b.js"])
	assert.Equal(t, before[glob], after[glob])
	assert.Equal(t, before["dir:src"], after["dir:src"])
	require.NoError(t, os.Rename("src/a.js", "src/new.js"))
	renamed := FingerprintDependencies(root, keys)
	assert.NotEqual(t, after[glob], renamed[glob])
	assert.NotEqual(t, after["dir:src"], renamed["dir:src"])
	assert.Equal(t, "f2ba8f84ab5c1bce84a7b441cb1959cfc7093b7f", renamed["file:src/new.js"])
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
		"file:alias":  "f04aaf82a00323718412dc713f231e108921aaeb",
		"file:broken": "absent",
		"file:.":      "directory",
	}, got)
}

func TestFingerprintSharedFile(t *testing.T) {
	root := t.TempDir()
	file := filepath.Join(root, "shared.js")
	require.NoError(t, os.WriteFile(file, nil, 0644))
	s := newSnapshot(root)
	defer s.close()
	require.Equal(t, emptyBlob, s.lookup("file:shared.js"))
	require.NoError(t, os.WriteFile(file, []byte("changed"), 0644))
	assert.Equal(t, emptyBlob, s.lookup("file:shared.js"))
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
	assert.NotEqual(t, emptyBlob, match)
	outside := got["outside"]
	assert.Equal(t, []string{"unreadable_dependency"}, outside.IncompleteReasons())
	assert.Len(t, outside.Fingerprints, 1) // Only the shared runtime.
}
