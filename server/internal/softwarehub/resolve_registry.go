package softwarehub

import (
	"encoding/base64"
	"encoding/hex"
	"regexp"
	"slices"
	"strings"
)

var (
	npmName      = regexp.MustCompile(`^(@[a-z0-9][a-z0-9._-]*/)?[a-z0-9][a-z0-9._-]*$`)
	npmVersion   = regexp.MustCompile(`^` + triple + `(-[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*)?$`)
	condaName    = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]*$`)
	condaVersion = regexp.MustCompile(`^[0-9][A-Za-z0-9._+]*$`)
	condaBuild   = regexp.MustCompile(`^[A-Za-z0-9_]+$`)
)

func npmFilename(q Query) string {
	return q.Name[strings.LastIndexByte(q.Name, '/')+1:] + "-" + q.Version + ".tgz"
}

func npmURL(q Query) string { return npmRoot + q.Name + "/-/" + npmFilename(q) }

func npmAllows(rules []string, target string) bool {
	positive, matched := false, false
	for _, rule := range rules {
		if rule == "!"+target {
			return false
		}
		if !strings.HasPrefix(rule, "!") {
			positive = true
		}
		if rule == target || rule == "any" {
			matched = true
		}
	}
	return !positive || matched
}

func (r resolver) npm(q Query) ([]Asset, error) {
	var data struct {
		Name, Version string
		OS, CPU       []string
		Dist          struct {
			Tarball, Integrity string
			Size               int64
		}
	}
	endpoint := npmRoot + strings.Replace(q.Name, "/", "%2f", 1) + "/" + q.Version
	if err := r.json(endpoint, &data); err != nil {
		return nil, err
	}
	if data.Name != q.Name || (q.Version != "latest" && q.Version != data.Version) || !npmVersion.MatchString(data.Version) {
		return nil, errMetadata
	}
	if !npmAllows(data.OS, "linux") || !npmAllows(data.CPU, strings.TrimPrefix(q.Platform, "linux-")) {
		return nil, errMissing
	}
	q.Version = data.Version
	if q.Filename == "" {
		q.Filename = npmFilename(q)
	}
	if !ValidQuery(q) || data.Dist.Tarball != npmURL(q) {
		return nil, errMetadata
	}
	sri, ok := strings.CutPrefix(data.Dist.Integrity, "sha512-")
	hash, err := base64.StdEncoding.Strict().DecodeString(sri)
	if !ok || err != nil || len(hash) != 64 || base64.StdEncoding.EncodeToString(hash) != sri {
		return nil, errMetadata
	}
	// unpackedSize is not the size of the tarball.
	size := data.Dist.Size
	if size == 0 {
		size, err = r.size(npmURL(q))
		if err != nil {
			return nil, err
		}
	}
	return []Asset{{Query: q, Bytes: size, SHA512: hex.EncodeToString(hash), URLs: []string{npmURL(q)}}}, nil
}

func condaFile(q Query) bool {
	build, ok := strings.CutPrefix(q.Filename, q.Name+"-"+q.Version+"-")
	if !ok {
		return false
	}
	for _, ext := range []string{".conda", ".tar.bz2"} {
		if s, ok := strings.CutSuffix(build, ext); ok {
			return condaBuild.MatchString(s)
		}
	}
	return false
}

func condaURL(q Query, raw string) bool {
	dir := "linux-64"
	if q.Platform == "linux-arm64" {
		dir = "linux-aarch64"
	}
	return raw == condaRoot+dir+"/"+q.Filename || raw == condaRoot+"noarch/"+q.Filename
}

func (r resolver) conda(q Query) ([]Asset, error) {
	var data struct {
		Distributions []struct {
			Basename, Version, SHA256 string
			DownloadURL               string `json:"download_url"`
			Size                      int64
			Attrs                     struct{ Subdir string }
			Labels                    []string
		}
	}
	if err := r.json("https://api.anaconda.org/release/conda-forge/"+q.Name+"/"+q.Version, &data); err != nil {
		return nil, err
	}
	var out []Asset
	for _, d := range data.Distributions {
		dir, file, ok := strings.Cut(d.Basename, "/")
		if !ok || d.Version != q.Version || dir != d.Attrs.Subdir || !slices.Contains(d.Labels, "main") ||
			slices.Contains(d.Labels, "broken") || (q.Filename != "" && q.Filename != file) {
			continue
		}
		raw := condaRoot + d.Basename
		if d.DownloadURL != raw && "https:"+d.DownloadURL != raw {
			continue
		}
		candidate := q
		candidate.Filename = file
		a := Asset{Query: candidate, Bytes: d.Size, SHA256: d.SHA256, URLs: []string{raw}}
		if ValidAsset(a) {
			out = append(out, a)
		}
		if len(out) > maxAssets {
			break
		}
	}
	return out, nil
}
