package runner

import (
	"crypto/sha1"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestFingerprintJestConfig(t *testing.T) {
	for _, tc := range []struct {
		name     string
		config   string // The file Jest read, or empty for an object in another config's projects.
		index    string
		files    map[string]string
		command  string
		modules  []string
		projects []string
		want     []string
		reasons  []string
	}{
		{
			name: "unconventional name and shared imports", config: "ci/unit.js", index: "0",
			files: map[string]string{
				"ci/unit.js":     `module.exports = {...require('./shared/base'), preset: '../presets/web', transform: {'x': '<rootDir>/tr.js'}}`,
				"ci/shared/base": "", "ci/shared/base.js": "import x from './deep'", "ci/shared/deep/index.ts": "",
				"presets/web/jest-preset.js": "",
			},
			want: []string{
				"file:ci/unit.js", "file:ci/shared/base", "glob:ci/shared/base{,.*,/package.json,/index.*,/jest-preset.*}",
				"file:presets/web/jest-preset.js",
			},
		},
		{
			name: "second project", config: "b.js", index: "1",
			files: map[string]string{"a.js": "", "b.js": "import './deep'", "deep.mjs": ""},
			want:  []string{"file:b.js", "file:deep.mjs"},
		},
		{
			name: "inline project", index: "1",
			files:   map[string]string{"ci/all.js": "module.exports = {projects: [{}, require('./b')]}", "ci/b.js": ""},
			command: "jest --config=ci/all.js",
			want:    []string{"file:ci/all.js", "file:ci/b.js"},
		},
		{
			name: "workspace package", config: "jest.config.js", index: "0",
			files: map[string]string{
				"jest.config.js": "module.exports = require('@acme/jest-config/base')", "tools/jest/package.json": `{"name":"@acme/jest-config"}`,
			},
			want: []string{"glob-content:tools/jest/**"},
		},
		{
			name: "global setup", config: "jest.config.js", index: "0", modules: []string{"setup.js"},
			files: map[string]string{"jest.config.js": "", "setup.js": "const v = require('./v')", "v.json": "1"},
			want:  []string{"file:setup.js", "file:v.json"},
		},
		{
			name: "files read by outside modules", config: "jest.config.js", index: "0", modules: []string{"tools/transform.js", "tools/setup.js"},
			files: map[string]string{
				"jest.config.js": "", "locales/en.json": "",
				"tools/transform.js": "const key = hash(fs.readFileSync(__filename), fs.readFileSync(path.join(__dirname, '..', 'locales', 'en.json')))",
				"tools/setup.js":     "fs.readdirSync('locales'); fs.existsSync('flags.json')",
			},
			want: []string{"file:tools/transform.js", "file:locales/en.json", "dir:locales", "file:flags.json"},
		},
		{
			name: "read then deleted", config: "jest.config.js", index: "0", modules: []string{"setup.js", "teardown.js"},
			files:   map[string]string{"jest.config.js": "", "setup.js": "fs.existsSync('flag')", "teardown.js": "fs.rmSync('flag')"},
			reasons: []string{"untracked_config"},
		},
		{
			name: "every extended tsconfig", config: "jest.config.js", index: "0",
			files: map[string]string{
				"jest.config.js": "", "tsconfig.json": `{"extends": ["./config/a.json", "./config/b"]}`, "config/a.json": "", "config/b.json": "",
			},
			want: []string{"file:config/a.json", "file:config/b.json"},
		},
		{
			name: "projects beside this one", config: "ci/unit.js", index: "1", projects: []string{"pkg/a", "ci/unit.js"},
			files: map[string]string{
				"jest.config.js": "module.exports = {projects: ['pkg/*', 'ci/*.js']}",
				"ci/unit.js":     "", "ci/int.js": "require('../lib/match')", "lib/match.js": "", "pkg/a/package.json": "{}",
			},
			want: []string{
				"file:jest.config.js", "file:ci/unit.js", "file:lib/match.js", "glob-content:**/{package.json,jest.config.*}",
				"glob-content:**/unit.js", "glob-content:ci/*.{js,cjs,mjs,ts,cts,mts,json}",
			},
		},
		{
			name: "config outside the checkout", config: "../other/jest.config.js", index: "0",
			files:   map[string]string{"jest.config.js": ""},
			reasons: []string{"untracked_config"},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := realTempDir(t)
			t.Chdir(root)
			for name, body := range tc.files {
				require.NoError(t, os.MkdirAll(filepath.Dir(name), 0o755))
				require.NoError(t, os.WriteFile(name, []byte(body), 0o600))
			}
			config := tc.config
			if config != "" {
				config = filepath.Join(root, config)
			}
			if tc.projects == nil {
				tc.projects = make([]string, 2)
			}
			for _, names := range [][]string{tc.modules, tc.projects} {
				for i, name := range names {
					names[i] = filepath.Join(root, name)
				}
			}
			r := RunResult{Dependencies: map[string]*DependencyReceipt{"a": {
				Selector: "a", full: true, modules: tc.modules,
				projects: []jestProject{{RootDir: root, Projects: tc.projects, ConfigID: fmt.Sprintf("%x", sha1.Sum([]byte(root+config+tc.index)))[:32]}},
			}}}
			got := r.FingerprintJestDependencies(root, tc.command)["a"]
			assert.Equal(t, tc.reasons, got.IncompleteReasons())
			for _, key := range tc.want {
				assert.Contains(t, got.Fingerprints, key)
			}
		})
	}
}

func TestJestConfigComputesInputs(t *testing.T) {
	for source, want := range map[string]bool{
		"const { readFileSync } = require('fs'); readFileSync('./.swcrc', 'utf8')":  false,
		"import {\n  existsSync\n} from 'fs'; export default { preset: 'ts-jest' }": false,
		"fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, '')":        false,
		"require(process.env.BASE)":                                        true,
		"require('./config/' + process.env.NODE_ENV)":                      true,
		"fs.readFileSync('fixtures/' + name, 'utf8')":                      true,
		"fs.readFileSync(`.env.${process.env.NODE_ENV}`)":                  true,
		"const load = require('fs').readFileSync\nload('flag')":            true,
		"import { readFileSync as load } from 'fs'":                        true,
		"promisify(fs.readFile)('flag')":                                   true,
		"dotenv.config({ path: ['.env.local', '.env'] })":                  true,
		"module.exports = { preset: process.env.CI ? './ci' : './local' }": true,
		"require('child_process').execSync('cat flag')":                    true,
	} {
		assert.Equal(t, want, computesInputs(source), source)
	}
}
