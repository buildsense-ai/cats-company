package softwarehub

import (
	"regexp"
	"strings"
)

var (
	pythonName    = regexp.MustCompile(`^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$`)
	pythonSep     = regexp.MustCompile(`[-_.]+`)
	pythonVersion = regexp.MustCompile(`^[0-9]+(\.[0-9]+)*((a|b|rc)[0-9]+)?(\.post[0-9]+)?(\.dev[0-9]+)?$`)
	wheelBuild    = regexp.MustCompile(`^[0-9][A-Za-z0-9_]*$`)
	wheelTag      = regexp.MustCompile(`^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)*$`)
	linuxTag      = regexp.MustCompile(`^(linux|manylinux(1|2010|2014)|(manylinux|musllinux)_[0-9]+_[0-9]+)_(x86_64|aarch64)$`)
)

func normalizePython(s string) string {
	return pythonSep.ReplaceAllString(strings.ToLower(s), "-")
}

func pythonFile(q Query) bool {
	name := normalizePython(q.Name)
	for _, ext := range []string{".tar.gz", ".zip"} {
		if dist, ok := strings.CutSuffix(q.Filename, "-"+q.Version+ext); ok {
			return pythonName.MatchString(dist) && normalizePython(dist) == name
		}
	}
	stem, ok := strings.CutSuffix(q.Filename, ".whl")
	parts := strings.Split(stem, "-")
	if !ok || (len(parts) != 5 && len(parts) != 6) || !pythonName.MatchString(parts[0]) ||
		normalizePython(parts[0]) != name || parts[1] != q.Version || (len(parts) == 6 && !wheelBuild.MatchString(parts[2])) {
		return false
	}
	tags := parts[len(parts)-3:]
	if !wheelTag.MatchString(tags[0]) || !wheelTag.MatchString(tags[1]) {
		return false
	}
	if tags[2] == "any" {
		return tags[1] == "none"
	}
	arch := "x86_64"
	if q.Platform == "linux-arm64" {
		arch = "aarch64"
	}
	// Every compressed platform tag must match, not just one substring.
	for tag := range strings.SplitSeq(tags[2], ".") {
		if !linuxTag.MatchString(tag) || !strings.HasSuffix(tag, "_"+arch) {
			return false
		}
	}
	return true
}

func pythonURLs(q Query, raw string) []string {
	path, ok := strings.CutPrefix(raw, pythonSites[0].root)
	if !ok || !pythonPath.MatchString(path) || !strings.HasSuffix(path, "/"+q.Filename) {
		return nil
	}
	return mappedURLs(pythonSites, path)
}

func (r resolver) pypi(q Query) ([]Asset, error) {
	q.Name = normalizePython(q.Name)
	endpoint := "https://pypi.org/pypi/" + q.Name
	if q.Version != "latest" {
		endpoint += "/" + q.Version
	}
	var data struct {
		Info struct {
			Name, Version string
			Yanked        bool
		}
		URLs []struct {
			Filename, URL, PackageType string
			Size                       int64
			Digests                    struct{ SHA256 string }
			Yanked                     bool
		}
	}
	if err := r.json(endpoint+"/json", &data); err != nil {
		return nil, err
	}
	if !pythonName.MatchString(data.Info.Name) || normalizePython(data.Info.Name) != q.Name ||
		(q.Version != "latest" && data.Info.Version != q.Version) || !pythonVersion.MatchString(data.Info.Version) {
		return nil, errMetadata
	}
	if data.Info.Yanked {
		return nil, errMissing
	}
	q.Version = data.Info.Version
	var out []Asset
	for _, file := range data.URLs {
		if file.Yanked || (q.Filename != "" && q.Filename != file.Filename) {
			continue
		}
		candidate := q
		candidate.Filename = file.Filename
		if candidate.Filename == "" || !ValidQuery(candidate) {
			continue
		}
		kind := "sdist"
		if strings.HasSuffix(candidate.Filename, ".whl") {
			kind = "bdist_wheel"
		}
		if file.PackageType != kind {
			continue
		}
		a := Asset{Query: candidate, Bytes: file.Size, SHA256: file.Digests.SHA256, URLs: pythonURLs(candidate, file.URL)}
		if ValidAsset(a) {
			out = append(out, a)
		}
		if len(out) > maxAssets {
			break
		}
	}
	return out, nil
}
