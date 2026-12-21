// Package softwarecache separates public metadata and anonymous demand signals
// (server writable) from verified regional availability (publisher writable).
package softwarecache

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/openchat/openchat/server/internal/softwarehub"
)

const (
	LockTTL      = 7 * 24 * time.Hour
	MaxPublished = 4096
	maxShard     = 128 // 256 shards. No directory grows with unbounded lookups.
)

var (
	ErrState      = errors.New("invalid or unavailable software cache state")
	idPattern     = regexp.MustCompile(`^hub-([0-9a-f]{40})@1/linux-(x64|arm64)$`)
	bucketPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$`)
	shards        [256]sync.Mutex
)

func ValidBucket(region, bucket string) bool {
	return (region == "cn-huanan-02" || region == "cn-hangzhou" || region == "cn-shanghai") && bucketPattern.MatchString(bucket)
}

// Transports can change without changing content. An upstream replacement with
// the same version but different bytes can never inherit this ID or its heat.
func Key(a softwarehub.Asset) string {
	a.URLs = nil
	b, _ := json.Marshal(a)
	return fmt.Sprintf("%x", sha256.Sum256(b))
}

func ID(a softwarehub.Asset) string     { return "hub-" + Key(a)[:40] + "@1/" + a.Platform }
func Object(a softwarehub.Asset) string { return "software/hub/" + Key(a) + "/package.bin" }
func IsID(id string) bool               { return idPattern.MatchString(id) }

// One local writer process per state directory. Atomic replacements allow a
// separate publisher to scan a read-only mount without observing torn records.
type Record struct {
	Asset       softwarehub.Asset `json:"asset"`
	Resolved    int64             `json:"resolved"`
	LastSuccess int64             `json:"last_success,omitempty"`
	Successes   int64             `json:"successes,omitempty"`
	Failures    int64             `json:"failures,omitempty"`
	ElapsedMS   int64             `json:"elapsed_ms,omitempty"`
	Reused      int64             `json:"reused,omitempty"`
	// Only successful, non-local transfers count towards promotion. No raw
	// account IDs, lease IDs, package credentials or user files are stored.
	Demand map[string]int64 `json:"demand,omitempty"`
}

func (r Record) Heat(since time.Time) int {
	n := 0
	for _, stamp := range r.Demand {
		if stamp >= since.Unix() {
			n++
		}
	}
	return n
}

func read(path string, max int64, v any) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, max+1))
	if err != nil || int64(len(b)) > max || json.Unmarshal(b, v) != nil {
		return ErrState
	}
	return nil
}

func write(path string, v any) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".sw-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	err = json.NewEncoder(f).Encode(v)
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), path)
}

func load(path, key string) (Record, error) {
	var r Record
	if err := read(path, 32<<10, &r); err != nil {
		return Record{}, err
	}
	if !softwarehub.ValidAsset(r.Asset) || Key(r.Asset)[:40] != key || len(r.Demand) > 128 {
		return Record{}, ErrState
	}
	return r, nil
}

func Lookup(dir, id string, now time.Time) (softwarehub.Asset, error) {
	match := idPattern.FindStringSubmatch(id)
	if len(match) == 0 || !filepath.IsAbs(dir) {
		return softwarehub.Asset{}, ErrState
	}
	key := match[1]
	r, err := load(filepath.Join(dir, key[:2], key+".json"), key)
	if err != nil || r.Resolved < now.Add(-LockTTL).Unix() || ID(r.Asset) != id {
		return softwarehub.Asset{}, ErrState
	}
	return r.Asset, nil
}

func update(dir string, a softwarehub.Asset, now time.Time, change func(*Record)) error {
	if !filepath.IsAbs(dir) || !softwarehub.ValidAsset(a) {
		return ErrState
	}
	key := Key(a)[:40]
	mutex := &shards[sha256.Sum256([]byte(key[:2]))[0]]
	mutex.Lock()
	defer mutex.Unlock()
	folder := filepath.Join(dir, key[:2])
	file := filepath.Join(folder, key+".json")
	r, err := load(file, key)
	if errors.Is(err, os.ErrNotExist) {
		if err = os.MkdirAll(folder, 0700); err != nil {
			return err
		}
		files, err := os.ReadDir(folder)
		if err != nil {
			return err
		}
		if len(files) >= maxShard {
			// Do not evict a usable lock to make space for another request.
			removed := false
			for _, e := range files {
				if e.Type().IsRegular() && strings.HasSuffix(e.Name(), ".json") {
					p := filepath.Join(folder, e.Name())
					old, err := load(p, strings.TrimSuffix(e.Name(), ".json"))
					if err == nil && max(old.Resolved, old.LastSuccess) < now.Add(-30*24*time.Hour).Unix() && os.Remove(p) == nil {
						removed = true
						break
					}
				}
			}
			if !removed {
				return ErrState
			}
		}
		r = Record{Asset: a, Resolved: now.Unix()}
	} else if err != nil || Key(r.Asset) != Key(a) {
		return ErrState
	}
	change(&r)
	return write(file, r)
}

func Save(dir string, a softwarehub.Asset, now time.Time) error {
	return update(dir, a, now, func(r *Record) { r.Resolved = now.Unix(); r.Asset = a })
}

func Observe(dir string, a softwarehub.Asset, rental string, ok, reused bool, elapsed time.Duration, now time.Time) error {
	return update(dir, a, now, func(r *Record) {
		r.ElapsedMS += max(0, elapsed.Milliseconds())
		if !ok {
			r.Failures++
			return
		}
		r.Successes++
		r.LastSuccess = now.Unix()
		if reused {
			r.Reused++
			return
		}
		if r.Demand == nil {
			r.Demand = map[string]int64{}
		}
		id := fmt.Sprintf("%x", sha256.Sum256([]byte(Key(a)+":"+rental)))[:24]
		if _, found := r.Demand[id]; !found && len(r.Demand) >= 128 {
			var oldest string
			for k, t := range r.Demand {
				if oldest == "" || t < r.Demand[oldest] {
					oldest = k
				}
			}
			delete(r.Demand, oldest)
		}
		r.Demand[id] = now.Unix()
	})
}

// Scan fails closed on corrupt records. Missing demand must never be interpreted
// by the publisher as an instruction to evict the entire cache.
func Scan(dir string) ([]Record, error) {
	if !filepath.IsAbs(dir) {
		return nil, ErrState
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var out []Record
	for _, shard := range entries {
		if !shard.IsDir() || len(shard.Name()) != 2 {
			continue
		}
		folder := filepath.Join(dir, shard.Name())
		files, err := os.ReadDir(folder)
		if err != nil {
			return nil, err
		}
		for _, e := range files {
			if !strings.HasSuffix(e.Name(), ".json") {
				continue
			}
			key := strings.TrimSuffix(e.Name(), ".json")
			if !e.Type().IsRegular() || !strings.HasPrefix(key, shard.Name()) {
				return nil, ErrState
			}
			r, err := load(filepath.Join(folder, e.Name()), key)
			if err != nil {
				return nil, err
			}
			out = append(out, r)
		}
	}
	return out, nil
}

type Copy struct {
	Bucket   string `json:"bucket"`
	Verified int64  `json:"verified"`
	Pending  int64  `json:"pending,omitempty"`
	Retired  int64  `json:"retired,omitempty"`
}
type Entry struct {
	Asset  softwarehub.Asset `json:"asset"`
	Copies map[string]Copy   `json:"copies"`
}
type Catalog map[string]Entry

func (c Catalog) Regions(a softwarehub.Asset, buckets map[string]string) []string {
	regions := []string{}
	for region, copy := range c[Key(a)].Copies {
		if copy.Verified > 0 && copy.Retired == 0 && copy.Bucket == buckets[region] {
			regions = append(regions, region)
		}
	}
	slices.Sort(regions)
	return regions
}

func (c Catalog) valid() bool {
	if len(c) > MaxPublished {
		return false
	}
	for k, e := range c {
		if !softwarehub.ValidAsset(e.Asset) || Key(e.Asset) != k || len(e.Copies) == 0 {
			return false
		}
		for region, v := range e.Copies {
			if !ValidBucket(region, v.Bucket) || v.Verified < 0 || v.Pending < 0 || v.Retired < 0 || (v.Verified == 0) == (v.Pending == 0) {
				return false
			}
		}
	}
	return true
}
func ReadCatalog(path string) (Catalog, error) {
	var c Catalog
	if !filepath.IsAbs(path) {
		return nil, ErrState
	}
	if err := read(path, 64<<20, &c); err != nil {
		return nil, err
	}
	if c == nil || !c.valid() {
		return nil, ErrState
	}
	return c, nil
}
func (c Catalog) Publish(path string) error {
	if !filepath.IsAbs(path) || c == nil || !c.valid() {
		return ErrState
	}
	return write(path, c)
}
