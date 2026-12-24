package runner

import (
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const emptyBlob = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391" // git hash-object --stdin </dev/null

// Jest records real paths, but a temporary directory can be behind a symlink.
func realTempDir(t *testing.T) string {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	require.NoError(t, err)
	return dir
}

func TestFingerprintDependencies(t *testing.T) {
	root := t.TempDir()
	t.Chdir(root)
	require.NoError(t, os.MkdirAll("src/a", 0755))
	require.NoError(t, os.WriteFile("src/a.js", []byte("abc"), 0644))
	require.NoError(t, os.WriteFile("src/a/b.js", nil, 0644))
	const glob = "glob:src/**/*.js"
	const recursive = "glob:**/*.js"
	keys := []string{glob, recursive, "file:src/a/b.js", "file:src/new.js", "dir:src", "dir:missing", "glob:missing/**"}
	before := FingerprintDependencies(root, "", keys)
	// a.js sorts before a/b.js, opposite to directory walk order.
	require.Equal(t, map[string]string{
		glob:              "f82f940d8e6872e929db9906a14a033d9a08ce9b",
		recursive:         "f82f940d8e6872e929db9906a14a033d9a08ce9b",
		"dir:src":         "9a0ec676acdbf6d5b10432dbad75088a748bd9db",
		"file:src/a/b.js": emptyBlob,
		"file:src/new.js": "absent",
		"dir:missing":     "absent",
		"glob:missing/**": emptyBlob,
	}, before)
	for _, dir := range []string{"src/a/node_modules", "src/a/.git"} {
		require.NoError(t, os.Mkdir(dir, 0755))
		require.NoError(t, os.WriteFile(dir+"/ignored.js", nil, 0644))
	}
	assert.Equal(t, before, FingerprintDependencies(root, "", keys))
	require.NoError(t, os.WriteFile("src/a/b.js", []byte("changed"), 0644))
	after := FingerprintDependencies(root, "", keys)
	assert.NotEqual(t, before["file:src/a/b.js"], after["file:src/a/b.js"])
	assert.Equal(t, before[glob], after[glob])
	assert.Equal(t, after[glob], after[recursive])
	assert.Equal(t, before["dir:src"], after["dir:src"])
	require.NoError(t, os.Rename("src/a.js", "src/new.js"))
	renamed := FingerprintDependencies(root, "", keys)
	assert.NotEqual(t, after[glob], renamed[glob])
	assert.Equal(t, renamed[glob], renamed[recursive])
	assert.NotEqual(t, after["dir:src"], renamed["dir:src"])
	assert.Equal(t, "f2ba8f84ab5c1bce84a7b441cb1959cfc7093b7f", renamed["file:src/new.js"])
}

func TestFingerprintRecursiveMockGlobs(t *testing.T) {
	for _, tc := range []struct {
		name  string
		key   string
		files []string
		want  string
	}{
		{
			name:  "checkout",
			key:   "glob:**/__mocks__/pkg{.*,/index.*}",
			files: []string{"a/__mocks__/pkg.js", "b/__mocks__/pkg/index.js", "b/__mocks__/pkg-extra.js"},
			want:  "6021722eea734f521a928535f975c7d8c0c49959",
		},
		{
			name:  "subfolder",
			key:   "glob:web/**/__mocks__/pkg{.*,/index.*}",
			files: []string{"web/__mocks__/pkg.js", "web/b/__mocks__/pkg/index.js", "web-other/__mocks__/pkg.js"},
			want:  "ef85f71f1b106d2801795443b651d544d82d8551",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := t.TempDir()
			for _, name := range tc.files {
				file := filepath.Join(root, name)
				require.NoError(t, os.MkdirAll(filepath.Dir(file), 0755))
				require.NoError(t, os.WriteFile(file, nil, 0644))
			}
			assert.Equal(t, tc.want, FingerprintDependencies(root, "", []string{tc.key})[tc.key])
		})
	}
}

func TestFingerprintGlobsWithUnreadableEntries(t *testing.T) {
	root := t.TempDir()
	t.Chdir(root)
	outside := t.TempDir()
	for _, dir := range []string{"web/__mocks__", filepath.Join(outside, "__mocks__")} {
		require.NoError(t, os.MkdirAll(dir, 0755))
		require.NoError(t, os.WriteFile(filepath.Join(dir, "foo.ts"), nil, 0644))
	}
	const mocks = "glob:**/__mocks__/foo{.*,/index.*}"
	const scoped = "glob:web/**/__mocks__/foo{.*,/index.*}"
	const named = "glob:**/blocked*"
	keys := []string{mocks, scoped, named, "glob:**/.babelrc*"}
	clean := FingerprintDependencies(root, "", keys)
	require.Len(t, clean, len(keys))
	require.NotEqual(t, emptyBlob, clean[mocks])
	require.Equal(t, clean[mocks], clean[scoped])
	const name = "blocked.ts"
	require.NoError(t, os.WriteFile(name, nil, 0644))
	want := FingerprintDependencies(root, "", keys)
	require.NotEqual(t, clean[named], want[named])
	require.NoError(t, os.Remove(name))

	for _, target := range []string{outside, filepath.Join(outside, "missing"), filepath.Join(root, "web"), filepath.Join(root, "web/__mocks__/foo.ts"), "../.."} {
		t.Run(target, func(t *testing.T) {
			require.NoError(t, os.Symlink(target, name))
			t.Cleanup(func() { require.NoError(t, os.Remove(name)) })
			got := FingerprintDependencies(root, "", keys)
			if strings.HasPrefix(target, root) {
				// The listing says where a link inside the checkout leads.
				assert.NotEqual(t, want[named], got[named])
				got[named] = want[named]
			}
			assert.Equal(t, want, got)
			assert.Empty(t, FingerprintDependencies(root, "", []string{
				"file:" + name, "glob:" + name + "{,.*,/package.json,/index,/index.*}",
			}))
		})
	}
	assert.Equal(t, clean, FingerprintDependencies(root, "", keys))

	t.Run("symlink cycle", func(t *testing.T) {
		require.NoError(t, os.Symlink("loop", "loop"))
		t.Cleanup(func() { require.NoError(t, os.Remove("loop")) })
		assert.Equal(t, map[string]string{scoped: clean[scoped]}, FingerprintDependencies(root, "", keys))
	})

	t.Run("unreadable directory", func(t *testing.T) {
		require.NoError(t, os.MkdirAll(name+"/__mocks__", 0755))
		require.NoError(t, os.WriteFile(name+"/__mocks__/foo.ts", nil, 0644))
		s := newSnapshot(root, "")
		defer s.close()
		s.globFS.dirs[name] = globDirectory{err: fs.ErrPermission}
		assert.Equal(t, want, s.values(keys))
		assert.Empty(t, s.values([]string{"glob:blocked.ts/**/*.ts"}))

		after := FingerprintDependencies(root, "", keys)
		assert.NotEqual(t, want[mocks], after[mocks])
		assert.Equal(t, want[scoped], after[scoped])
	})
}

func TestFingerprintUnavailableInputs(t *testing.T) {
	root := t.TempDir()
	t.Chdir(root)
	t.Setenv("PATH", "")
	require.NoError(t, os.WriteFile("labels", []byte("{\"save\":\"Save\"}\n"), 0644))
	require.NoError(t, os.Symlink("labels", "alias"))
	require.NoError(t, os.Symlink("missing", "broken"))
	require.NoError(t, os.Symlink("../outside", "escape"))
	got := FingerprintDependencies(root, "", []string{
		"file:alias", "file:broken", "file:escape", "glob:esc*", "file:../outside", "file:/absolute",
		"dir:labels", "file:.", "glob:[abc", "glob:**/no-match", "runtime:node", "runtime:unknown", "env:PATH",
	})
	assert.Equal(t, map[string]string{
		"file:alias":       "24d8ffd6ca0efe3055969e27c3797cb13ce7041f",
		"file:broken":      "f114bf53c6821896ae7b2bf2d0e29695dac8b920",
		"glob:**/no-match": emptyBlob,
		"file:.":           "directory",
	}, got)
}

func TestFingerprintLinksAndFileTypes(t *testing.T) {
	const module = "glob:current{,.*}"
	for _, tc := range []struct {
		name, key string
		change    func() error
	}{
		{"link to another file with the same contents", "file:current.js", func() error { return relink("b.js", "current.js") }},
		{"module resolved through another link", module, func() error { return relink("b.js", "current.js") }},
		{"file below a retargeted directory link", "file:dir/f", func() error { return relink("d2", "dir") }},
		{"link replaced by a copy", "file:current.js", func() error { return os.Rename("a.js", "current.js") }},
		{"executable bit", "file:a.js", func() error { return os.Chmod("a.js", 0o755) }},
		{"read-only file", "file:a.js", func() error { return os.Chmod("a.js", 0o444) }},
		{"listed file replaced by a link", "dir:d1/sub", func() error {
			if err := os.Remove("d1/sub/f@"); err != nil {
				return err
			}
			return os.Symlink("../../a.js", "d1/sub/f")
		}},
		{"listed directory replaced by a file", "dir:d1", func() error {
			if err := os.RemoveAll("d1/sub"); err != nil {
				return err
			}
			return os.WriteFile("d1/sub", nil, 0o600)
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := t.TempDir()
			t.Chdir(root)
			for _, dir := range []string{"d1/sub", "d2/sub"} {
				require.NoError(t, os.MkdirAll(dir, 0o755))
			}
			for _, file := range []string{"a.js", "b.js", "d1/f", "d2/f", "d1/sub/f@"} {
				require.NoError(t, os.WriteFile(file, []byte("same"), 0o600))
			}
			require.NoError(t, os.Symlink("a.js", "current.js"))
			require.NoError(t, os.Symlink("d1", "dir"))
			before := FingerprintDependencies(root, "", []string{tc.key})
			require.Len(t, before, 1)
			require.NoError(t, tc.change())
			after := FingerprintDependencies(root, "", []string{tc.key})
			require.Len(t, after, 1)
			assert.NotEqual(t, before, after)
		})
	}
}

func relink(target, name string) error {
	if err := os.Remove(name); err != nil {
		return err
	}
	return os.Symlink(target, name)
}

func TestFingerprintInputsWrittenDuringTheRun(t *testing.T) {
	root := realTempDir(t)
	t.Chdir(root)
	require.NoError(t, os.Mkdir("dir", 0o755))
	require.NoError(t, os.WriteFile("file", nil, 0o600))
	require.NoError(t, os.WriteFile("target", nil, 0o600))
	require.NoError(t, os.Symlink("file", "link"))
	tick := func() { time.Sleep(20 * time.Millisecond) } // File systems can use a coarse clock.
	tick()
	r := RunResult{jestStarted: time.Now(), Dependencies: map[string]*DependencyReceipt{
		"file": {Selector: "file", full: true, Files: []string{filepath.Join(root, "file")}},
		"link": {Selector: "link", full: true, Files: []string{filepath.Join(root, "link")}},
		"dir":  {Selector: "dir", full: true, Dirs: []string{filepath.Join(root, "dir")}},
	}}
	reasons := func(selector string) []string {
		receipt := r.FingerprintJestDependencies(root, "")[selector]
		return receipt.IncompleteReasons()
	}
	assert.Empty(t, reasons("file"))
	assert.Empty(t, reasons("dir"))
	assert.Empty(t, reasons("link"))
	tick()
	require.NoError(t, relink("target", "link"))
	assert.Equal(t, []string{"unreadable_dependency"}, reasons("link"))
	modified := time.Now().Add(-time.Hour)
	require.NoError(t, os.WriteFile("file", []byte("new"), 0o600))
	require.NoError(t, os.Chtimes("file", modified, modified))
	require.NoError(t, os.WriteFile("dir/new", nil, 0o600))
	assert.Equal(t, []string{"unreadable_dependency"}, reasons("file"))
	assert.Equal(t, []string{"unreadable_dependency"}, reasons("dir"))
}

func TestFingerprintJobInputs(t *testing.T) {
	root := t.TempDir()
	for _, dir := range []string{"a", "b"} {
		require.NoError(t, os.Mkdir(filepath.Join(root, dir), 0o755))
	}
	keys := []string{"run:cwd", "run:command"}
	t.Chdir(filepath.Join(root, "a"))
	a := FingerprintDependencies(root, "jest", keys)
	require.Len(t, a, len(keys))
	assert.NotEqual(t, a["run:command"], FingerprintDependencies(root, "jest --config two.js", keys)["run:command"])
	t.Chdir(filepath.Join(root, "b"))
	assert.NotEqual(t, a["run:cwd"], FingerprintDependencies(root, "jest", keys)["run:cwd"])
}

func TestFingerprintSharedFile(t *testing.T) {
	root := t.TempDir()
	file := filepath.Join(root, "shared.js")
	require.NoError(t, os.WriteFile(file, nil, 0644))
	s := newSnapshot(root, "")
	defer s.close()
	require.Equal(t, emptyBlob, s.lookup("file:shared.js"))
	require.NoError(t, os.WriteFile(file, []byte("changed"), 0644))
	assert.Equal(t, emptyBlob, s.lookup("file:shared.js"))
}

func TestFingerprintJestPaths(t *testing.T) {
	parent := realTempDir(t)
	root := filepath.Join(parent, "[repo]")
	require.NoError(t, os.Mkdir(root, 0755))
	file := filepath.Join(root, "[slug].js")
	require.NoError(t, os.WriteFile(file, nil, 0644))
	pattern := filepath.ToSlash(parent) + `/\[repo\]/\[slug\]{,.*}`
	r := RunResult{Dependencies: map[string]*DependencyReceipt{
		file:      {Selector: "[slug].js", full: true, Files: []string{file}, Globs: []string{pattern}, Dirs: []string{root}},
		"outside": {Selector: "outside", full: true, Files: []string{root + "-other/test.js"}},
	}}
	got := r.FingerprintJestDependencies(root, "")
	inside := got["[slug].js"]
	assert.Empty(t, inside.IncompleteReasons())
	assert.Contains(t, inside.Fingerprints, "dir:.")
	assert.Contains(t, inside.Fingerprints, "file:[slug].js")
	match := inside.Fingerprints[`glob:\[slug\]{,.*}`]
	require.NotEmpty(t, match)
	assert.NotEqual(t, emptyBlob, match)
	outside := got["outside"]
	assert.Equal(t, []string{"unreadable_dependency"}, outside.IncompleteReasons())
	assert.NotContains(t, outside.Fingerprints, "file:../[repo]-other/test.js")
}

func TestFingerprintJestGlobals(t *testing.T) {
	const filesSetting = "BUILDKITE_TEST_ENGINE_DEPENDENCY_GLOBAL_FILES"
	t.Setenv(filesSetting, "")
	t.Setenv("BUILDKITE_TEST_ENGINE_DEPENDENCY_GLOBAL_ENV", "TZ")
	t.Setenv("TZ", "UTC")
	root := realTempDir(t)
	project := filepath.Join(root, "packages", "[app]")
	require.NoError(t, os.MkdirAll(project, 0755))
	t.Chdir(project)
	manifest := filepath.Join(project, "package.json")
	for _, file := range []string{manifest, filepath.Join(root, "yarn.lock"), "jest.config.ts", ".babelrc"} {
		require.NoError(t, os.WriteFile(file, nil, 0600))
	}
	r := RunResult{Dependencies: map[string]*DependencyReceipt{
		"a": {Selector: "a", full: true, Files: []string{manifest}},
		"b": {Selector: "b", full: true},
	}}
	receipts := r.FingerprintJestDependencies(root, "")
	a, b := receipts["a"], receipts["b"]
	require.Empty(t, a.IncompleteReasons())
	require.Empty(t, b.IncompleteReasons())
	require.Equal(t, a.Fingerprints, b.Fingerprints)
	before := a.Fingerprints
	for _, key := range []string{"file:yarn.lock", "file:packages/[app]/package.json", "file:packages/[app]/.babelrc"} {
		assert.Equal(t, emptyBlob, before[key], key)
	}
	assert.Equal(t, "absent", before["file:pnpm-lock.yaml"])
	assert.Equal(t, emptyBlob, before["glob:babel.config.*"])
	const jestGlob = "glob-content:**/jest.config{,.*}.{js,ts,mjs,cjs,mts,cts,json}"
	require.NotEmpty(t, before[jestGlob])
	keys := slices.Collect(maps.Keys(before))
	assert.Equal(t, before, FingerprintDependencies(root, "", keys))

	t.Run("override replaces only shared file defaults", func(t *testing.T) {
		t.Setenv(filesSetting, " \n\t ")
		assert.Equal(t, before, r.FingerprintJestDependencies(root, "")["b"].Fingerprints)

		t.Setenv(filesSetting, ".env.test")
		overridden := r.FingerprintJestDependencies(root, "")
		b := overridden["b"]
		require.NotEmpty(t, before["runtime:node"])
		require.NotEmpty(t, before["env:TZ"])
		expected := map[string]string{"env:TZ": before["env:TZ"], "file:.env.test": "absent"}
		for _, key := range jobInputs {
			expected[key] = before[key]
		}
		assert.Empty(t, b.IncompleteReasons())
		assert.Equal(t, expected, b.Fingerprints)
		expected["file:packages/[app]/package.json"] = emptyBlob
		assert.Equal(t, expected, overridden["a"].Fingerprints)

		t.Setenv(filesSetting, "different.txt")
		assert.Equal(t, expected, FingerprintDependencies(root, "", slices.Collect(maps.Keys(expected))))
		assert.Equal(t, before, FingerprintDependencies(root, "", keys))
	})

	require.NoError(t, os.Mkdir("src", 0755))
	require.NoError(t, os.WriteFile("src/jest.config.ts.html", []byte("coverage report"), 0600))
	assert.Equal(t, before, FingerprintDependencies(root, "", keys))
	for _, name := range []string{".babelrc", ".babelignore"} {
		file := "src/" + name
		require.NoError(t, os.WriteFile(file, nil, 0600))
		assert.NotEqual(t, before, FingerprintDependencies(root, "", keys), file)
		updated := r.FingerprintJestDependencies(root, "")["b"]
		require.Empty(t, updated.IncompleteReasons())
		key := "file:packages/[app]/" + file
		assert.Equal(t, emptyBlob, updated.Fingerprints[key])
		require.NoError(t, os.WriteFile(file, []byte("changed"), 0600))
		assert.NotEqual(t, updated.Fingerprints, FingerprintDependencies(root, "", slices.Collect(maps.Keys(updated.Fingerprints))))
		require.NoError(t, os.Remove(file))
	}
	for file, key := range map[string]string{
		"src/jest.config.base.js": jestGlob,
		"src/tsconfig.test.json":  "glob-content:**/tsconfig*.json",
	} {
		require.NoError(t, os.WriteFile(file, nil, 0600))
		added := FingerprintDependencies(root, "", keys)
		assert.NotEqual(t, before[key], added[key], file)
		assert.Subset(t, r.FingerprintJestDependencies(root, "")["b"].Fingerprints, added)
		require.NoError(t, os.WriteFile(file, []byte("changed"), 0600))
		assert.NotEqual(t, added[key], FingerprintDependencies(root, "", keys)[key], file)
		require.NoError(t, os.Remove(file))
		assert.Equal(t, before[key], FingerprintDependencies(root, "", keys)[key], file)
	}

	const ignore = "file:packages/[app]/.babelignore"
	require.Equal(t, "absent", before[ignore])
	require.NoError(t, os.WriteFile(".babelignore", nil, 0600))
	assert.Equal(t, emptyBlob, FingerprintDependencies(root, "", keys)[ignore])
	require.NoError(t, os.WriteFile(".babelignore", []byte("dist/\n"), 0600))
	assert.Equal(t, "849ddff3b7ec917b5f4563e9a6d3ea63ea512a70", FingerprintDependencies(root, "", keys)[ignore])
	require.NoError(t, os.Remove(".babelignore"))
	assert.Equal(t, "absent", FingerprintDependencies(root, "", keys)[ignore])

	require.NoError(t, os.WriteFile("jest.config.ts", []byte("export default {}"), 0600))
	require.NoError(t, os.Remove(filepath.Join(root, "yarn.lock")))
	require.NoError(t, os.WriteFile(filepath.Join(root, "babel.config.cjs"), nil, 0600))
	after := FingerprintDependencies(root, "", keys)
	assert.NotEqual(t, before[jestGlob], after[jestGlob])
	assert.Equal(t, "absent", after["file:yarn.lock"])
	assert.NotEqual(t, emptyBlob, after["glob:babel.config.*"])
	assert.Equal(t, emptyBlob, r.FingerprintJestDependencies(root, "")["b"].Fingerprints["file:babel.config.cjs"])

	require.NoError(t, os.Symlink("../outside", filepath.Join(root, "yarn.lock")))
	for _, receipt := range r.FingerprintJestDependencies(root, "") {
		assert.NotContains(t, receipt.Fingerprints, "file:yarn.lock")
		assert.Equal(t, []string{"unreadable_dependency"}, receipt.IncompleteReasons())
	}
}

func TestFingerprintJestExtraGlobals(t *testing.T) {
	root := t.TempDir()
	t.Chdir(root)
	t.Setenv("BUILDKITE_TEST_ENGINE_DEPENDENCY_GLOBAL_FILES", "./.env.test\nconfigs/**/*.{json,js}\nnode_modules/fixture/input.txt\n")
	t.Setenv("BUILDKITE_TEST_ENGINE_DEPENDENCY_GLOBAL_ENV", "TZ TEST_MODE")
	t.Setenv("TZ", "UTC")
	t.Setenv("TEST_MODE", "")
	require.NoError(t, os.Unsetenv("TEST_MODE"))
	t.Setenv("UNLISTED_TEST_INPUT", "control")
	require.NoError(t, os.WriteFile(".env.test", []byte("abc"), 0600))
	require.NoError(t, os.MkdirAll("configs/nested", 0755))
	require.NoError(t, os.WriteFile("configs/nested/relay.json", nil, 0600))
	require.NoError(t, os.MkdirAll("node_modules/fixture", 0755))
	require.NoError(t, os.WriteFile("node_modules/fixture/input.txt", nil, 0600))
	r := RunResult{Dependencies: map[string]*DependencyReceipt{
		"a": {Selector: "a", full: true},
		"b": {Selector: "b", full: true},
	}}
	receipts := r.FingerprintJestDependencies(root, "")
	a := receipts["a"]
	before := a.Fingerprints
	require.Empty(t, a.IncompleteReasons())
	require.Equal(t, before, receipts["b"].Fingerprints)
	assert.Equal(t, "f2ba8f84ab5c1bce84a7b441cb1959cfc7093b7f", before["file:.env.test"])
	assert.Equal(t, emptyBlob, before["file:node_modules/fixture/input.txt"])
	assert.NotContains(t, before, "file:configs/nested/relay.json")
	assert.Regexp(t, `^[a-f0-9]{40}$`, before["env:TZ"])
	assert.Equal(t, "absent", before["env:TEST_MODE"])
	assert.NotContains(t, before, "env:UNLISTED_TEST_INPUT")
	keys := append(slices.Collect(maps.Keys(before)), "env:UNLISTED_TEST_INPUT")
	assert.Equal(t, before, FingerprintDependencies(root, "", keys))

	t.Setenv("TZ", "Australia/Brisbane")
	t.Setenv("TEST_MODE", "")
	require.NoError(t, os.Remove(".env.test"))
	require.NoError(t, os.WriteFile("node_modules/fixture/input.txt", []byte("changed"), 0600))
	require.NoError(t, os.WriteFile("configs/nested/relay.json", []byte("changed"), 0600))
	const glob = "glob-content:configs/**/*.{json,js}"
	edited := FingerprintDependencies(root, "", keys)
	assert.NotEqual(t, before[glob], edited[glob])
	require.NoError(t, os.WriteFile("configs/nested/another.js", nil, 0600))
	after := FingerprintDependencies(root, "", keys)
	assert.NotEqual(t, before["env:TZ"], after["env:TZ"])
	assert.Regexp(t, `^[a-f0-9]{40}$`, after["env:TEST_MODE"])
	assert.Equal(t, "absent", after["file:.env.test"])
	assert.NotEqual(t, before["file:node_modules/fixture/input.txt"], after["file:node_modules/fixture/input.txt"])
	assert.NotEqual(t, edited[glob], after[glob])

	t.Setenv("BUILDKITE_TEST_ENGINE_DEPENDENCY_GLOBAL_ENV", "TEST_MODE")
	assert.NotContains(t, FingerprintDependencies(root, "", keys), "env:TZ")
	t.Setenv("BUILDKITE_TEST_ENGINE_DEPENDENCY_GLOBAL_ENV", "TZ,TEST_MODE")
	a = r.FingerprintJestDependencies(root, "")["a"]
	assert.Empty(t, a.IncompleteReasons())
	assert.Equal(t, after, a.Fingerprints)
	assert.Equal(t, after, FingerprintDependencies(root, "", keys))

	t.Setenv("BUILDKITE_TEST_ENGINE_DEPENDENCY_GLOBAL_ENV", "TZ=UTC")
	a = r.FingerprintJestDependencies(root, "")["a"]
	assert.Equal(t, []string{"unreadable_dependency"}, a.IncompleteReasons())

	t.Setenv("BUILDKITE_TEST_ENGINE_DEPENDENCY_GLOBAL_ENV", "")
	t.Setenv("BUILDKITE_TEST_ENGINE_DEPENDENCY_GLOBAL_FILES", "configs")
	a = r.FingerprintJestDependencies(root, "")["a"]
	assert.Equal(t, []string{"unreadable_dependency"}, a.IncompleteReasons())
	assert.NotContains(t, a.Fingerprints, "file:configs")

	t.Run("new inputs from a workspace", func(t *testing.T) {
		root := t.TempDir()
		web := filepath.Join(root, "packages", "web")
		require.NoError(t, os.MkdirAll(web, 0755))
		t.Chdir(web)
		t.Setenv("BUILDKITE_TEST_ENGINE_DEPENDENCY_GLOBAL_FILES", "packages/web/.env.test\n**/fixture.json")
		a := r.FingerprintJestDependencies(root, "")["a"]
		require.Empty(t, a.IncompleteReasons())
		const file, glob = "file:packages/web/.env.test", "glob-content:**/fixture.json"
		keys := []string{file, glob}
		before := map[string]string{file: "absent", glob: emptyBlob}
		assert.Equal(t, before, map[string]string{file: a.Fingerprints[file], glob: a.Fingerprints[glob]})
		for _, name := range []string{".git", "node_modules"} {
			require.NoError(t, os.Mkdir(filepath.Join(root, name), 0755))
			require.NoError(t, os.WriteFile(filepath.Join(root, name, "fixture.json"), nil, 0600))
		}
		assert.Equal(t, before, FingerprintDependencies(root, "", keys))
		require.NoError(t, os.WriteFile(".env.test", nil, 0600))
		require.NoError(t, os.WriteFile("fixture.json", nil, 0600))
		after := FingerprintDependencies(root, "", keys)
		assert.Equal(t, emptyBlob, after[file])
		assert.NotEqual(t, before[glob], after[glob])
	})
}
