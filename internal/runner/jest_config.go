package runner

import (
	"bytes"
	"crypto/sha1" // #nosec G505 -- Jest's config ID.
	"encoding/hex"
	"encoding/json"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/kballard/go-shellquote"
)

// jestProject identifies the config a test file ran with. Jest hashes the root
// directory, the config's path and its index in projects into the ID.
type jestProject struct {
	RootDir  string   `json:"root_dir"`
	ConfigID string   `json:"config_id"`
	Projects []string `json:"projects"` // Paths, or empty for objects.
}

func (p jestProject) id() string { return p.RootDir + "\x00" + p.ConfigID }

// sources caches what bktest reads from the files Jest loads outside its test
// sandbox, where the recorder can't see their imports.
type sources struct {
	modules    map[string]importedFiles
	projects   map[string]importedFiles
	workspaces map[string]string
}

type importedFiles struct {
	keys             []string
	complete         bool
	missing, deletes bool // Whether a module reads a missing file, and whether one deletes files.
}

// outsideInputs returns the keys for the configs a test file ran with, the
// modules the recorder couldn't follow, and everything those import.
func (s *snapshot) outsideInputs(d *DependencyReceipt) importedFiles {
	result := importedFiles{complete: true}
	add := func(inputs importedFiles) {
		result.keys = append(result.keys, inputs.keys...)
		result.complete = result.complete && inputs.complete
		result.missing = result.missing || inputs.missing
		result.deletes = result.deletes || inputs.deletes
	}
	for _, project := range d.projects {
		inputs, ok := s.sources.projects[project.id()]
		if !ok {
			files, listed := s.configFiles(project)
			inputs = s.importsOf(files...)
			if listed {
				inputs.keys = append(inputs.keys, s.projectKeys(project.Projects)...)
			}
			if dir, err := filepath.Rel(s.root, project.RootDir); err == nil && filepath.IsLocal(dir) && customGlobalFiles() == "" {
				inputs.keys = append(inputs.keys, installKeys(filepath.ToSlash(dir))...)
			}
			s.sources.projects[project.id()] = inputs
		}
		add(inputs)
	}
	for _, module := range d.modules {
		inputs, ok := s.sources.modules[module]
		if !ok {
			name, err := filepath.Rel(s.root, module)
			if err == nil && filepath.IsLocal(name) {
				inputs = s.importsOf(filepath.ToSlash(name))
			}
			s.sources.modules[module] = inputs
		}
		add(inputs)
	}
	if result.missing && result.deletes {
		result.complete = false // A module may have read the file before the deletion.
	}
	return result
}

// configFiles returns the configs that a project comes from, and whether one lists the others.
func (s *snapshot) configFiles(p jestProject) (names []string, listed bool) {
	id, _ := hex.DecodeString(p.ConfigID)
	matches := func(file string, index string) bool {
		sum := sha1.Sum([]byte(p.RootDir + file + index)) // #nosec G401 -- Not authentication.
		return bytes.Equal(sum[:16], id)
	}
	matchesProject := func(file string) bool {
		for i := range max(1, len(p.Projects)) {
			if matches(file, strconv.Itoa(i)) {
				return true
			}
		}
		return false
	}
	if matchesProject("") {
		// An object in another config's projects list has no path of its own.
		return s.parentConfigs(), true
	}
	paths, err := s.globPaths()
	if err != nil {
		return nil, false
	}
	// Most configs have a conventional name, so look at those first.
	for _, conventional := range []bool{true, false} {
		for _, name := range paths {
			base := path.Base(name)
			if !slices.Contains(moduleExtensions, path.Ext(base)) || conventional != (base == "package.json" || strings.Contains(base, "jest")) {
				continue
			}
			if file := filepath.Join(s.root, name); matches(file, "Infinity") {
				return []string{name}, false
			} else if matchesProject(file) {
				return append(s.parentConfigs(), name), true
			}
		}
	}
	return nil, false
}

// projectKeys covers every listed project, because a change to another one, or
// a new one, can make it run the same test file.
func (s *snapshot) projectKeys(projects []string) []string {
	var keys, configs []string
	for _, project := range projects {
		name, err := filepath.Rel(s.root, project)
		if err != nil || !filepath.IsLocal(name) {
			continue
		}
		name = filepath.ToSlash(name)
		pattern := globLiteral.ReplaceAllString(name, `\$0`)
		if s.isFile(name) {
			keys = append(keys, "glob-content:**/"+path.Base(pattern), "glob-content:"+path.Join(path.Dir(pattern), "*.{js,cjs,mjs,ts,cts,mts,json}"))
		} else {
			keys = append(keys, "glob-content:**/{package.json,jest.config.*}")
		}
	}
	keys = uniqueInputs(keys)
	for _, key := range keys {
		_, matches := s.glob(strings.TrimPrefix(key, "glob-content:"))
		configs = append(configs, matches...)
	}
	return append(keys, slices.DeleteFunc(s.importsOf(configs...).keys, func(key string) bool {
		return slices.Contains(configs, strings.TrimPrefix(key, "file:"))
	})...)
}

func (s *snapshot) parentConfigs() []string {
	candidates := slices.Clone(s.commandFiles())
	for _, dir := range parents(s.workingDir()) {
		candidates = append(candidates, path.Join(dir, "package.json"))
		for _, ext := range moduleExtensions {
			candidates = append(candidates, path.Join(dir, "jest.config"+ext))
		}
	}
	return slices.DeleteFunc(candidates, func(name string) bool {
		return !strings.Contains(s.moduleSource(name), "projects")
	})
}

// commandFiles returns the checkout's files that the test command names,
// directly or through a package.json script.
func (s *snapshot) commandFiles() []string {
	var scripts map[string]string
	for _, dir := range parents(s.workingDir()) {
		if name := path.Join(dir, "package.json"); s.isFile(name) {
			scripts = s.manifest(name).Scripts
			break
		}
	}
	var files []string
	seen := make(map[string]bool)
	var visit func(command string)
	visit = func(command string) {
		words, err := shellquote.Split(command)
		if err != nil {
			words = strings.Fields(command)
		}
		for _, word := range words {
			if script := scripts[word]; script != "" && !seen[word] {
				seen[word] = true
				visit(script)
			}
			if flag, value, ok := strings.Cut(word, "="); ok && strings.HasPrefix(flag, "-") {
				word = value
			}
			name := path.Join(s.workingDir(), filepath.ToSlash(word))
			if filepath.IsLocal(name) && !strings.Contains("/"+name, "/node_modules/") && s.isFile(name) {
				files = append(files, name)
			}
		}
	}
	for command := range strings.SplitSeq(s.command, "\x00") {
		visit(command)
	}
	return files
}

var moduleExtensions = []string{".js", ".cjs", ".mjs", ".ts", ".cts", ".mts", ".json", ".jsx", ".tsx"}

const literal = "[\"'`][^\"'`\n]+[\"'`]"

const readFunctions = `(?:read(?:File|dir|link|Json)|realpath)\w*|(?:exists|l?stat|access|open|copyFile)(?:Sync)?|createReadStream|loadEnvFile`

// These find what a module loads or reads without running it.
var (
	stringLiteral = regexp.MustCompile("[\"'`]([^\"'`\n]+)[\"'`]")
	dirnameJoin   = regexp.MustCompile(`\b(?:path\.)?(?:join|resolve)\(\s*__dirname(?:\s*,\s*` + literal + `)+\s*\)`)
	dirnamePrefix = regexp.MustCompile("([\"'`])(?:<rootDir>|\\$\\{__dirname\\})/")
	importPath    = regexp.MustCompile(`(?:\bfrom|\bimport|\brequire(?:\.resolve)?|\b(?:preset|extends)["']?\s*:)\s*\(?\s*(\[[^\]]*\]|` + literal + `)`)
	readPath      = regexp.MustCompile(`(?:\b(?:read\w*|new URL|` + readFunctions + `)\(|\bpath\s*:)\s*(` + literal + `)`)
	pathUse       = regexp.MustCompile(`\b(?:(?:require(?:\.resolve)?|import|` + readFunctions + `)\s*\(|(?:path|preset)["']?\s*:)`)
	wholeLiteral  = regexp.MustCompile("^\\s*(?:\"[^\"\n]*\"|'[^'\n]*'|`[^`$\n]*`)\\s*[,;)}\\]/]")
	deletion      = regexp.MustCompile(`\b(?:rm|rmdir|unlink|rename|remove|emptyDir|move|rimraf)(?:Sync)?\(`)
	// Functions under another name, and calls whose inputs a path doesn't identify.
	untracked = regexp.MustCompile(`\b(?:(?:readFile|readdir|readlink|realpath)\w*|\w+Sync|createReadStream|ReadStream)(?:\s+as\b|[ \t]*\n\s*[^\s}]|\s*(?:[^\w\s(,}]|$))|` +
		`\b(?:glob|cp|copy)(?:Sync)?\(|\b(?:fetch|opendir\w*|openAsBlob|ReadStream)\(|\breaddir\w*\([^)]*recursive|[{,]\s*path\s*[,}]|` +
		`\b(?:from|import|require)[\s(]*["'](?:(?:node:)?child_process|execa|(?:fast-|tiny)?glob(?:by)?)["']`)
)

// computesInputs reports whether a module can load or read a file that its
// source doesn't name in full.
func computesInputs(source string) bool {
	return untracked.MatchString(source) || slices.ContainsFunc(pathUse.FindAllStringIndex(source, -1), func(match []int) bool {
		return !wholeLiteral.MatchString(source[match[1]:])
	})
}

func literals(source string) []string {
	var values []string
	for _, match := range stringLiteral.FindAllStringSubmatch(source, -1) {
		values = append(values, match[1])
	}
	return values
}

// importsOf follows the imports of modules that Jest loads outside its sandbox.
// No files means Jest used a module that bktest can't identify.
func (s *snapshot) importsOf(names ...string) importedFiles {
	result := importedFiles{complete: len(names) > 0}
	seen := make(map[string]bool)
	var visit func(name string)
	var visitPackage func(dir, imported string)
	visit = func(name string) {
		if seen[name] {
			return
		}
		seen[name] = true
		result.keys = append(result.keys, "file:"+name)
		source := dirnameJoin.ReplaceAllStringFunc(s.moduleSource(name), func(call string) string {
			return `"./` + path.Join(literals(call)...) + `"`
		})
		source = dirnamePrefix.ReplaceAllString(source, "$1./")
		source = strings.ReplaceAll(source, "__filename", `"./`+path.Base(name)+`"`)
		if computesInputs(source) {
			result.complete = false
		}
		dir := path.Dir(name)
		result.deletes = result.deletes || deletion.MatchString(source)
		for _, match := range readPath.FindAllStringSubmatch(source, -1) {
			missing := true
			// Node resolves these from the working directory, and helpers often from their own.
			for _, base := range []string{dir, s.workingDir()} {
				if file := path.Join(base, literals(match[1])[0]); filepath.IsLocal(file) {
					result.keys = append(result.keys, "file:"+file)
					if info, err := s.repo.Stat(file); err == nil {
						missing = false
						if info.IsDir() {
							result.keys = append(result.keys, "dir:"+file)
						}
					}
				}
			}
			result.missing = result.missing || missing
		}
		var imports []string
		for _, match := range importPath.FindAllStringSubmatch(source, -1) {
			imports = append(imports, literals(match[1])...)
		}
		for _, imported := range imports {
			if strings.HasPrefix(imported, "dotenv") || strings.HasPrefix(imported, "next/jest") {
				result.keys = append(result.keys, "glob-content:"+path.Join(globLiteral.ReplaceAllString(s.workingDir(), `\$0`), "{.env*,next.config.*}"))
			}
			if !strings.HasPrefix(imported, ".") && !path.IsAbs(imported) {
				if workspace, ok := s.workspace(imported); ok {
					visitPackage(workspace, imported)
				} else if strings.HasPrefix(imported, "@/") || strings.ContainsAny(imported[:1], "~#") {
					result.complete = false // An alias that only the project's own tooling can resolve.
				} else {
					// TypeScript can resolve bare imports from a base directory.
					for base := dir; ; base = path.Dir(base) {
						if file := s.resolveModule(path.Join(base, imported)); file != "" {
							visit(file)
							break
						}
						if base == "." {
							break
						}
					}
				}
				continue
			}
			base := path.Join(dir, imported)
			if path.IsAbs(imported) {
				rel, err := filepath.Rel(s.root, imported)
				if err != nil {
					rel = ".."
				}
				base = filepath.ToSlash(rel)
			}
			if base == "." || !filepath.IsLocal(base) {
				result.complete = false
				continue
			}
			pattern := globLiteral.ReplaceAllString(base, `\$0`)
			result.keys = append(result.keys, "glob:"+pattern+"{,.*,/package.json,/index.*,/jest-preset.*}")
			if s.isFile(path.Join(base, "package.json")) {
				visitPackage(base, "")
			} else if file := s.resolveModule(base); file != "" {
				visit(file)
			}
		}
	}
	visitPackage = func(dir, imported string) {
		result.keys = append(result.keys, "glob-content:"+globLiteral.ReplaceAllString(dir, `\$0`)+"/**")
		manifest := s.manifest(path.Join(dir, "package.json"))
		entry, ok := strings.CutPrefix(imported, manifest.Name+"/")
		if !ok {
			entry = manifest.Main
		}
		if file := s.resolveModule(path.Join(dir, entry)); file != "" {
			visit(file)
		}
	}
	for _, name := range names {
		visit(name)
	}
	return result
}

func (s *snapshot) moduleSource(name string) string {
	if !slices.Contains(moduleExtensions, path.Ext(name)) && path.Base(name) != ".babelrc" {
		return ""
	}
	data, err := s.repo.ReadFile(name)
	if err != nil {
		return ""
	}
	if path.Base(name) == "package.json" {
		data = s.manifest(name).Jest
	}
	return string(data)
}

type packageManifest struct {
	Name, Main string
	Scripts    map[string]string
	Jest       json.RawMessage
}

func (s *snapshot) manifest(name string) (manifest packageManifest) {
	if data, err := s.repo.ReadFile(name); err == nil {
		_ = json.Unmarshal(data, &manifest)
	}
	return manifest
}

func (s *snapshot) resolveModule(base string) string {
	if !filepath.IsLocal(base) {
		return ""
	}
	candidates := []string{base}
	for _, prefix := range []string{base, base + "/index", base + "/jest-preset"} {
		for _, ext := range moduleExtensions {
			candidates = append(candidates, prefix+ext)
		}
	}
	// TypeScript imports name the compiled file.
	if stem, ok := strings.CutSuffix(base, "js"); ok {
		candidates = append(candidates, stem+"ts", stem+"tsx")
	}
	if i := slices.IndexFunc(candidates, s.isFile); i >= 0 {
		return candidates[i]
	}
	return ""
}

// workspace returns the checkout directory of a package that a module imports by name.
func (s *snapshot) workspace(imported string) (string, bool) {
	if s.sources.workspaces == nil {
		s.sources.workspaces = make(map[string]string)
		paths, _ := s.globPaths()
		for _, name := range paths {
			if path.Base(name) != "package.json" || name == "package.json" {
				continue
			}
			if name, dir := s.manifest(name).Name, path.Dir(name); name != "" {
				s.sources.workspaces[name] = dir
			}
		}
	}
	segments := strings.SplitN(imported, "/", 3)
	name := segments[0]
	if strings.HasPrefix(name, "@") && len(segments) > 1 {
		name += "/" + segments[1]
	}
	dir, ok := s.sources.workspaces[name]
	return dir, ok
}

func (s *snapshot) isFile(name string) bool {
	info, err := s.repo.Stat(name)
	return err == nil && info.Mode().IsRegular()
}
