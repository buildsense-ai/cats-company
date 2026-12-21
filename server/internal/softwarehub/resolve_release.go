package softwarehub

import (
	"regexp"
	"strings"
)

const (
	nodeRoot  = "https://nodejs.org/dist/"
	npmRoot   = "https://registry.npmjs.org/"
	condaRoot = "https://conda.anaconda.org/conda-forge/"
	triple    = `(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)`
)

type origin struct{ name, root string }

var (
	blenderSites = []origin{
		{"blender", "https://download.blender.org/release/"},
		{"nju", "https://mirrors.nju.edu.cn/blender/release/"},
		{"tuna", "https://mirrors.tuna.tsinghua.edu.cn/blender/release/"},
		{"aliyun", "https://mirrors.aliyun.com/blender/release/"},
	}
	pythonSites = []origin{
		{"pypi", "https://files.pythonhosted.org/packages/"},
		{"tuna", "https://pypi.tuna.tsinghua.edu.cn/packages/"},
		{"aliyun", "https://mirrors.aliyun.com/pypi/packages/"},
		{"tencent", "https://mirrors.cloud.tencent.com/pypi/packages/"},
	}
	releaseVersion = regexp.MustCompile(`^` + triple + `$`)
	blenderPath    = regexp.MustCompile(`^Blender[0-9]+\.[0-9]+/blender-` + triple + `-linux-(x64|arm64)\.tar\.xz$`)
	nodePath       = regexp.MustCompile(`^v` + triple + `/node-v` + triple + `-linux-(x64|arm64)\.tar\.xz$`)
	pythonPath     = regexp.MustCompile(`^[a-f0-9]{2}/[a-f0-9]{2}/[a-f0-9]{60}/[A-Za-z0-9][A-Za-z0-9._+-]*\.(whl|tar\.gz|zip)$`)
	condaPath      = regexp.MustCompile(`^(linux-64|linux-aarch64|noarch)/[a-z0-9][A-Za-z0-9._+-]*\.(conda|tar\.bz2)$`)
)

// Site identifies an eligible download path; ValidAsset additionally checks
// the binding to the requested package, version, platform and other URLs.
func Site(rawURL string) string {
	if len(rawURL) > 512 {
		return ""
	}
	for _, s := range blenderSites {
		if path, ok := strings.CutPrefix(rawURL, s.root); ok && blenderPath.MatchString(path) {
			return s.name
		}
	}
	for _, s := range pythonSites {
		if path, ok := strings.CutPrefix(rawURL, s.root); ok && pythonPath.MatchString(path) {
			return s.name
		}
	}
	if path, ok := strings.CutPrefix(rawURL, nodeRoot); ok && nodePath.MatchString(path) {
		return "node"
	}
	if path, ok := strings.CutPrefix(rawURL, condaRoot); ok && condaPath.MatchString(path) {
		return "conda"
	}
	if path, ok := strings.CutPrefix(rawURL, npmRoot); ok {
		name, file, ok := strings.Cut(path, "/-/")
		if ok && npmName.MatchString(name) && filenameRE.MatchString(file) && strings.HasSuffix(file, ".tgz") {
			return "npm"
		}
	}
	return ""
}

func mappedURLs(sites []origin, path string) []string {
	urls := make([]string, len(sites))
	for i, s := range sites {
		urls[i] = s.root + path
	}
	return urls
}

func releaseFilename(q Query) string {
	prefix := "blender-"
	if q.Repo == "node" {
		prefix = "node-v"
	}
	return prefix + q.Version + "-" + q.Platform + ".tar.xz"
}

func releaseURLs(q Query) []string {
	if q.Repo == "node" {
		return []string{nodeRoot + "v" + q.Version + "/" + q.Filename}
	}
	series := q.Version[:strings.LastIndexByte(q.Version, '.')]
	return mappedURLs(blenderSites, "Blender"+series+"/"+q.Filename)
}

func (r resolver) release(q Query) ([]Asset, error) {
	q.Filename = releaseFilename(q)
	urls := releaseURLs(q)
	manifest := "blender-" + q.Version + ".sha256"
	if q.Repo == "node" {
		manifest = "SHASUMS256.txt"
	}
	data, err := r.metadata(strings.TrimSuffix(urls[0], q.Filename)+manifest, 256<<10)
	if err != nil {
		return nil, err
	}
	var digest string
	for line := range strings.SplitSeq(string(data), "\n") {
		fields := strings.Fields(line)
		if len(fields) != 2 || strings.TrimPrefix(fields[1], "*") != q.Filename {
			continue
		}
		if digest != "" || !sha256RE.MatchString(fields[0]) {
			return nil, errMetadata
		}
		digest = fields[0]
	}
	if digest == "" {
		return nil, errMissing
	}
	n, err := r.size(urls[0])
	if err != nil {
		return nil, err
	}
	return []Asset{{Query: q, URLs: urls, SHA256: digest, Bytes: n}}, nil
}
