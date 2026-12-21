package softwarecache

import (
	"context"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"io"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/openchat/openchat/server/internal/softwarehub"
)

// Only the separate publisher process owns storage write credentials. A repo
// must be explicitly approved for redistribution, not just for resolution.
type Policy struct {
	StateDir      string              `json:"state_dir"`
	PublishedFile string              `json:"published_file"`
	Buckets       map[string]string   `json:"buckets"`
	Approved      []string            `json:"approved_repositories"`
	Packages      map[string][]string `json:"approved_packages,omitempty"`
	MinRentals    int                 `json:"min_rentals"`
	WindowDays    int                 `json:"window_days"`
	RetainDays    int                 `json:"retain_days"`
	MaxCopies     int                 `json:"max_copies_per_run"`
	MaxBytes      int64               `json:"max_bytes_per_run"`
	MaxStored     int64               `json:"max_stored_bytes"`
	Prewarm       []softwarehub.Query `json:"prewarm,omitempty"`
}

// General registries host unrelated projects under different licenses. Approve
// a project, not each version, filename or architecture.
func (p Policy) approved(q softwarehub.Query) bool {
	return slices.Contains(p.Approved, q.Repo) && (q.Repo == "node" || q.Repo == "blender" || slices.Contains(p.Packages[q.Repo], q.Name))
}

func (p Policy) valid() bool {
	if !filepath.IsAbs(p.StateDir) || !filepath.IsAbs(p.PublishedFile) || len(p.Buckets) == 0 || len(p.Approved) == 0 || p.MinRentals < 1 || p.MinRentals > 128 || p.WindowDays < 1 || p.WindowDays > 30 || p.RetainDays < p.WindowDays || p.RetainDays > 365 || p.MaxCopies < 1 || p.MaxCopies > 256 || p.MaxBytes <= 0 || p.MaxStored <= 0 || len(p.Prewarm) > 64 {
		return false
	}
	for region, bucket := range p.Buckets {
		if !ValidBucket(region, bucket) {
			return false
		}
	}
	for _, repo := range p.Approved {
		if !slices.Contains(softwarehub.Repositories(), repo) || (repo != "node" && repo != "blender" && len(p.Packages[repo]) == 0) {
			return false
		}
	}
	for _, q := range p.Prewarm {
		if !p.approved(q) || !softwarehub.ValidQuery(q) {
			return false
		}
	}
	return true
}

type Target interface {
	Put(context.Context, string, string, int64) error
	Get(context.Context, string) (io.ReadCloser, error)
	Delete(context.Context, string) error
}
type Publisher struct {
	Policy       Policy
	Open         func(region, bucket string) (Target, error)
	Apply, Prune bool
	resolve      func(context.Context, softwarehub.Query) ([]softwarehub.Asset, error)
	transport    http.RoundTripper
}
type Report struct {
	Records, Hot, Planned, Published, Deferred, Failed, Retired, Removed int
	PlannedBytes, StoredBytes, PendingBytes                              int64
	ByRegion                                                             map[string]int
}

func verifiedCopy(dst io.Writer, src io.Reader, a softwarehub.Asset) bool {
	var h hash.Hash = sha256.New()
	expected := a.SHA256
	if a.SHA512 != "" {
		h = sha512.New()
		expected = a.SHA512
	}
	n, err := io.Copy(io.MultiWriter(dst, h), io.LimitReader(src, a.Bytes+1))
	return err == nil && n == a.Bytes && fmt.Sprintf("%x", h.Sum(nil)) == expected
}

// Never accept bytes, digest overrides or a download location from a renter.
// Re-resolve the exact file independently even for locally popular software.
func (p Publisher) stage(ctx context.Context, a softwarehub.Asset) (string, error) {
	assets, err := p.resolve(ctx, a.Query)
	if err != nil {
		return "", ErrState
	}
	for _, fresh := range assets {
		if !softwarehub.ValidAsset(fresh) || Key(fresh) != Key(a) {
			continue
		}
		client := http.Client{Transport: p.transport, Timeout: 15 * time.Minute, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
		for _, raw := range fresh.URLs {
			req, err := http.NewRequestWithContext(ctx, http.MethodGet, raw, nil)
			if err != nil {
				continue
			}
			req.Header.Set("Accept-Encoding", "identity")
			res, err := client.Do(req)
			if err != nil {
				continue
			}
			if res.StatusCode != 200 || res.ContentLength >= 0 && res.ContentLength != a.Bytes || res.Header.Get("Content-Encoding") != "" && res.Header.Get("Content-Encoding") != "identity" {
				res.Body.Close()
				continue
			}
			f, err := os.CreateTemp("", "software-stage-*")
			if err != nil {
				res.Body.Close()
				return "", err
			}
			ok := verifiedCopy(f, res.Body, a)
			res.Body.Close()
			err = f.Close()
			if ok && err == nil {
				return f.Name(), nil
			}
			os.Remove(f.Name())
		}
	}
	return "", ErrState
}

func storeCopy(ctx context.Context, t Target, a softwarehub.Asset, file string) bool {
	key := Object(a)
	if t.Put(ctx, key, file, a.Bytes) != nil {
		return false
	}
	body, err := t.Get(ctx, key)
	if err != nil {
		return false
	}
	defer body.Close()
	return verifiedCopy(io.Discard, body, a)
}

// Run one bounded reconciliation. Use a single writer (e.g. systemd timer).
// The inventory is checkpointed after each independent regional success.
func (p Publisher) Run(ctx context.Context, now time.Time) (Report, error) {
	report := Report{ByRegion: map[string]int{}}
	cfg := p.Policy
	if !cfg.valid() || p.Apply && p.Open == nil || p.Prune && !p.Apply {
		return report, ErrState
	}
	if p.resolve == nil {
		p.resolve = softwarehub.Resolve
	}
	catalog, err := ReadCatalog(cfg.PublishedFile)
	if errors.Is(err, os.ErrNotExist) {
		catalog = Catalog{}
	} else if err != nil {
		return report, ErrState
	}
	rows, err := Scan(cfg.StateDir)
	if err != nil {
		return report, ErrState
	}
	report.Records = len(rows)
	since := now.AddDate(0, 0, -cfg.WindowDays)
	cold := now.AddDate(0, 0, -cfg.RetainDays).Unix()
	wanted := map[string]Record{}
	last := map[string]int64{}
	for _, r := range rows {
		k := Key(r.Asset)
		last[k] = r.LastSuccess
		if cfg.approved(r.Asset.Query) && r.Heat(since) >= cfg.MinRentals {
			wanted[k] = r
		}
	}
	report.Hot = len(wanted)
	seeds := map[string]bool{}
	for _, q := range cfg.Prewarm {
		assets, err := p.resolve(ctx, q)
		// An ambiguous wheel build must not warm every ABI by surprise.
		if err != nil || len(assets) != 1 || !softwarehub.ValidAsset(assets[0]) || assets[0].Repo != q.Repo || !cfg.approved(assets[0].Query) {
			report.Failed++
			continue
		}
		a := assets[0]
		k := Key(a)
		seeds[k] = true
		wanted[k] = Record{Asset: a}
	}
	for key, entry := range catalog {
		for region, copy := range entry.Copies {
			if copy.Verified > 0 {
				report.StoredBytes += entry.Asset.Bytes
			} else {
				report.PendingBytes += entry.Asset.Bytes
			}
			// No deletion if state is missing, seed discovery failed, or a target
			// changed. Retire first, wait at least a day beyond any issued grant.
			if !p.Prune || report.Failed != 0 || len(rows) == 0 || copy.Bucket != cfg.Buckets[region] || seeds[key] || max(last[key], copy.Verified, copy.Pending) >= cold {
				continue
			}
			if copy.Retired == 0 {
				copy.Retired = now.Unix()
				entry.Copies[region] = copy
				report.Retired++
			} else if now.Unix()-copy.Retired >= 86400 {
				t, err := p.Open(region, copy.Bucket)
				if err != nil || t.Delete(ctx, Object(entry.Asset)) != nil {
					report.Failed++
					continue
				}
				delete(entry.Copies, region)
				report.Removed++
				if copy.Verified > 0 {
					report.StoredBytes -= entry.Asset.Bytes
				} else {
					report.PendingBytes -= entry.Asset.Bytes
				}
				if len(entry.Copies) == 0 {
					delete(catalog, key)
				}
			} else {
				continue
			}
			if catalog.Publish(cfg.PublishedFile) != nil {
				return report, ErrState
			}
		}
	}
	reserved := report.StoredBytes + report.PendingBytes
	keys := slices.Sorted(maps.Keys(wanted))
	slices.SortStableFunc(keys, func(i, j string) int {
		if seeds[i] != seeds[j] {
			if seeds[i] {
				return -1
			}
			return 1
		}
		return wanted[j].Heat(since) - wanted[i].Heat(since)
	})
	regions := slices.Sorted(maps.Keys(cfg.Buckets))
	for _, k := range keys {
		if ctx.Err() != nil {
			return report, ctx.Err()
		}
		a := wanted[k].Asset
		e, exists := catalog[k]
		if !exists {
			if len(catalog) >= MaxPublished {
				report.Deferred++
				continue
			}
			e = Entry{Asset: a, Copies: map[string]Copy{}}
		}
		var targets []string
		for _, region := range regions {
			old, present := e.Copies[region]
			if present && old.Bucket != cfg.Buckets[region] {
				report.Failed++
				continue
			}
			if present && old.Verified > 0 && old.Retired == 0 {
				continue
			}
			if report.Planned >= cfg.MaxCopies || a.Bytes > cfg.MaxBytes-report.PlannedBytes || !present && a.Bytes > cfg.MaxStored-reserved {
				report.Deferred++
				continue
			}
			report.Planned++
			report.PlannedBytes += a.Bytes
			report.ByRegion[region]++
			targets = append(targets, region)
			if !present {
				reserved += a.Bytes
			}
		}
		if len(targets) == 0 || !p.Apply {
			continue
		}
		file, err := p.stage(ctx, a)
		if err != nil {
			report.Failed += len(targets)
			continue
		}
		for _, region := range targets {
			bucket := cfg.Buckets[region]
			t, err := p.Open(region, bucket)
			if err != nil {
				report.Failed++
				continue
			}
			// Journal before Put: an interrupted upload or failed readback cannot
			// create an untracked object or a grant. Retry only this exact key.
			old, present := e.Copies[region]
			e.Copies[region] = Copy{Bucket: bucket, Pending: now.Unix()}
			catalog[k] = e
			if catalog.Publish(cfg.PublishedFile) != nil {
				os.Remove(file)
				return report, ErrState
			}
			if present && old.Verified > 0 {
				report.StoredBytes -= a.Bytes
			}
			if old.Pending == 0 {
				report.PendingBytes += a.Bytes
			}
			if !storeCopy(ctx, t, a, file) {
				report.Failed++
				continue
			}
			e.Copies[region] = Copy{Bucket: bucket, Verified: now.Unix()}
			catalog[k] = e
			if catalog.Publish(cfg.PublishedFile) != nil {
				os.Remove(file)
				return report, ErrState
			}
			report.PendingBytes -= a.Bytes
			report.StoredBytes += a.Bytes
			report.Published++
		}
		os.Remove(file)
	}
	if report.Failed != 0 {
		return report, errors.New("software sync incomplete")
	}
	return report, nil
}

func ParsePolicy(data []byte) (Policy, error) {
	var cfg Policy
	d := json.NewDecoder(strings.NewReader(string(data)))
	d.DisallowUnknownFields()
	if d.Decode(&cfg) != nil || d.Decode(new(any)) != io.EOF || !cfg.valid() {
		return Policy{}, ErrState
	}
	return cfg, nil
}
