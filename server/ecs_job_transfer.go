package server

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/minio/minio-go/v7"
)

// This namespace is outside uploads/ and is never routed by HandleServeFile.
// The bucket must be private. Grants only allow a single fixed-size PUT.
const jobTransferPrefix = "catsco-transfer/ecs-v1/"
const jobTransferPart int64 = 256 << 20
const jobTransferTTL = time.Hour
const jobTransferGrantTTL = 5 * time.Minute

var jobTransferKey = regexp.MustCompile(`^catsco-transfer/ecs-v1/[a-f0-9]{32}/[0-9]{3}$`)
var jobFinalKey = regexp.MustCompile(`^uploads/ecs-jobs/[a-f0-9]{32}/[a-f0-9]{64}$`)
var errJobTransfer = errors.New("private job transfer failed")

func (z *zosUploadStorage) directJobs() bool {
	return z.client != nil && z.client.EndpointURL().Scheme == "https"
}

// The final key includes the server-generated random job ID. Keep the existing
// 128-bit namespace so the TTL sweeper also handles abandoned retries.
func jobTransferDir(key, digest string) string {
	id := sha256.Sum256([]byte(key + "\x00" + digest))
	return fmt.Sprintf("%s%x/", jobTransferPrefix, id[:16])
}

// Presign only at the start of a PUT attempt. SigV4 timestamps and TTLs are
// integral seconds; never round a short remaining lease up to one second.
func (z *zosUploadStorage) jobPartGrant(ctx context.Context, internal bool, name string, size int64) (string, error) {
	deadline, bounded := ctx.Deadline()
	ttl := jobTransferGrantTTL
	if bounded {
		ttl = min(ttl, time.Until(deadline).Truncate(time.Second))
	}
	if ctx.Err() != nil || ttl < time.Second || !jobTransferKey.MatchString(name) || size <= 0 || size > jobTransferPart {
		return "", errJobTransfer
	}
	headers := http.Header{"Content-Length": {strconv.FormatInt(size, 10)}}
	u, err := z.ecsSigner(internal).PresignHeader(ctx, http.MethodPut, z.bucket, name, ttl, nil, headers)
	if err != nil || u.Scheme != "https" || ctx.Err() != nil {
		return "", errJobTransfer
	}
	// Signing can cross a second boundary or block on a region lookup.
	q := u.Query()
	signed, err := time.Parse("20060102T150405Z", q.Get("X-Amz-Date"))
	if err != nil || q.Get("X-Amz-SignedHeaders") != "content-length;host" || q.Get("X-Amz-Signature") == "" ||
		q.Get("X-Amz-Expires") != strconv.Itoa(int(ttl/time.Second)) || (bounded && signed.Add(ttl).After(deadline)) {
		return "", errJobTransfer
	}
	return u.String(), nil
}

type jobTransferRunner func(context.Context, jobTarget, string, func(io.Reader, io.Writer) error) error

// Keep one authenticated session (and one pinned file and SHA state) for all
// parts. Cancellation must interrupt both reads and writes on its pipes.
func runJobTransferSSH(ctx context.Context, t jobTarget, cmd string, exchange func(io.Reader, io.Writer) error) error {
	tunnel, err := dialRentalSSH(ctx, t.host, t.password, t.fingerprint)
	if err != nil {
		return errJobTransfer
	}
	defer tunnel.Close()
	stop := context.AfterFunc(ctx, func() { tunnel.Close() })
	defer stop()
	session, err := tunnel.target.NewSession()
	if err != nil {
		return errJobTransfer
	}
	defer session.Close()
	stdin, err := session.StdinPipe()
	if err != nil {
		return errJobTransfer
	}
	stdout, err := session.StdoutPipe()
	if err != nil {
		return errJobTransfer
	}
	stderr := &rentalLimitBuffer{limit: 4096}
	session.Stderr = stderr
	if session.Start(cmd) != nil || exchange(stdout, stdin) != nil || session.Wait() != nil || stderr.truncated || ctx.Err() != nil {
		return errJobTransfer
	}
	return nil
}

// The verified host receives only temporary object grants on SSH stdin, never
// credentials or a write grant for the final key. Do not echo stderr or URLs.
func (z *zosUploadStorage) transferJobObject(ctx context.Context, t jobTarget, f jobRemoteFile, key string, run jobTransferRunner) error {
	if !jobFinalKey.MatchString(key) || !jobRemotePathValid(f.Path) || !jobRemoteDigest.MatchString(f.SHA256) || f.Size <= 0 || f.Size > jobRemoteFileMax {
		return errJobTransfer
	}
	// A worker may die after ZOS commits the copy but before SaveECSJob.
	// Only the server can write this job-specific, content-bound final key.
	final, statErr := z.client.StatObject(ctx, z.bucket, key, minio.StatObjectOptions{})
	if statErr == nil && final.Size == f.Size && final.Metadata.Get("X-Amz-Meta-Sha256") == f.SHA256 {
		return nil
	}
	if statErr != nil && minio.ToErrorResponse(statErr).StatusCode != http.StatusNotFound {
		return errJobTransfer
	}
	prefix := jobTransferDir(key, f.SHA256)
	var candidates []string
	var parts []minio.CopySrcOptions
	for off := int64(0); off < f.Size; off += jobTransferPart {
		name := fmt.Sprintf("%s%03d", prefix, len(parts))
		size := min(jobTransferPart, f.Size-off)
		// HEAD is only a hint. The host must hash even apparently complete
		// parts, and needs a fresh grant to repair a same-size mismatch.
		info, err := z.client.StatObject(ctx, z.bucket, name, minio.StatObjectOptions{})
		if err != nil && minio.ToErrorResponse(err).StatusCode != http.StatusNotFound {
			return errJobTransfer
		}
		var candidate string
		if err == nil && info.Size == size && jobRemoteKey.MatchString(info.ETag) {
			candidate = info.ETag
		}
		candidates = append(candidates, candidate)
		parts = append(parts, minio.CopySrcOptions{Bucket: z.bucket, Object: name})
	}
	// The shell argument is fixed code only, with no user-supplied literals.
	cmd := "python3 -ISB -X utf8 -c 'import base64;exec(base64.b64decode(\"" + base64.StdEncoding.EncodeToString([]byte(jobTransferScript)) + "\"))'"
	runCtx, cancelRun := context.WithTimeout(ctx, 30*time.Minute)
	defer cancelRun()
	var receipt struct {
		SHA   string
		ETags []string
	}
	err := run(runCtx, t, cmd, func(stdout io.Reader, stdin io.Writer) error {
		enc := json.NewEncoder(stdin)
		if enc.Encode([]any{f.Path, f.Size, jobTransferPart, candidates, f.SHA256}) != nil {
			return errJobTransfer
		}
		// Only the index comes from the host. Bound the entire transcript and
		// allow at most the script's three attempts per part, in file order.
		out := &io.LimitedReader{R: stdout, N: jobRemoteReplyMax + 1}
		lines := bufio.NewScanner(out)
		last, attempts := -1, 0
		for lines.Scan() {
			raw, request := strings.CutPrefix(lines.Text(), "PUT ")
			if !request {
				if json.Unmarshal(lines.Bytes(), &receipt) != nil || lines.Scan() || lines.Err() != nil || out.N == 0 {
					return errJobTransfer
				}
				return nil
			}
			i, err := strconv.Atoi(raw)
			if err != nil || i < 0 || i >= len(parts) || i < last {
				return errJobTransfer
			}
			if i != last {
				last, attempts = i, 0
			}
			attempts++
			if attempts > 3 || out.N == 0 {
				return errJobTransfer
			}
			size := min(jobTransferPart, f.Size-int64(i)*jobTransferPart)
			grant, err := z.jobPartGrant(runCtx, t.internalZOS, parts[i].Object, size)
			if err != nil || enc.Encode(grant) != nil {
				return errJobTransfer
			}
		}
		return errJobTransfer // missing receipt
	})
	if err != nil || receipt.SHA != f.SHA256 || len(receipt.ETags) != len(parts) {
		return errJobTransfer
	}
	for i := range parts {
		etag := receipt.ETags[i]
		if !jobRemoteKey.MatchString(etag) {
			return errJobTransfer
		}
		info, err := z.client.StatObject(ctx, z.bucket, parts[i].Object, minio.StatObjectOptions{})
		if err != nil || info.Size != min(jobTransferPart, f.Size-int64(i)*jobTransferPart) || info.ETag != etag {
			return errJobTransfer
		}
		parts[i].MatchETag = etag
	}
	if err := z.copyJobParts(ctx, key, f, parts); err != nil {
		return errJobTransfer
	}
	info, err := z.client.StatObject(ctx, z.bucket, key, minio.StatObjectOptions{})
	if err != nil || info.Size != f.Size {
		return errJobTransfer
	}
	// Leave parts on any failure for the next attempt or the TTL sweep.
	cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	for _, part := range parts {
		if cleanup.Err() != nil {
			break
		}
		z.removeTransfer(cleanup, part.Object)
	}
	return nil
}

// Reuse the same O_NOFOLLOW/inode/version checks as the legacy SSH stream.
// No redirect following, no proxies, no whole-part buffers. ETags are checked
// against each single PUT's MD5; the manifest SHA-256 covers the entire stream.
const jobTransferScript = `import hashlib, http.client, json, os, stat, sys, time, urllib.parse
` + jobRemoteFiles + `
path, size, part_size, candidates, expected = json.loads(input())

def version(s):
    return (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns)

def read_part(src, offset, length, sha, conn=None):
    # Commit a new SHA state only once, even if a PUT lost its response.
    sha = sha.copy()
    md5 = hashlib.md5(usedforsecurity=False)
    src.seek(offset)
    while length:
        data = src.read(min(length, 1 << 20))
        if not data:
            sys.exit(1)
        if conn is not None:
            conn.send(data)
        sha.update(data)
        md5.update(data)
        length -= len(data)
    return sha, md5.hexdigest()

def send_part(src, offset, length, sha, index, candidate):
    if candidate:
        updated, digest = read_part(src, offset, length, sha)
        if candidate == digest:
            return updated, digest
    for delay in (0, 1, 2):
        if delay:
            time.sleep(delay)
        print('PUT', index, flush=True)
        u = urllib.parse.urlsplit(json.loads(input()))
        if u.scheme != 'https':
            sys.exit(1)
        conn = http.client.HTTPSConnection(u.netloc, timeout=120)
        try:
            conn.putrequest('PUT', u.path + '?' + u.query)
            conn.putheader('Content-Length', str(length))
            conn.endheaders()
            updated, digest = read_part(src, offset, length, sha, conn)
            r = conn.getresponse()
            if r.status == 200:
                if r.getheader('ETag','').strip('"') == digest:
                    return updated, digest
            elif r.status not in (403, 408, 429, 500, 502, 503, 504):
                sys.exit(1)
        except (OSError, http.client.HTTPException):
            pass
        finally:
            conn.close()
    sys.exit(1)

sha = hashlib.sha256()
etags = []
with pin(path) as (fd, st):
    if not stat.S_ISREG(st.st_mode) or st.st_size != size:
        sys.exit(1)
    with open('/proc/self/fd/%d' % fd, 'rb') as src:
        for i, offset in enumerate(range(0, size, part_size)):
            length = min(part_size, size - offset)
            sha, digest = send_part(src, offset, length, sha, i, candidates[i])
            etags.append(digest)
        if version(os.fstat(src.fileno())) != version(st) or sha.hexdigest() != expected:
            sys.exit(1)
print(json.dumps(dict(SHA=sha.hexdigest(), ETags=etags)))
`

func (z *zosUploadStorage) removeTransfer(ctx context.Context, key string) {
	if jobTransferKey.MatchString(key) && z.client.RemoveObject(ctx, z.bucket, key, minio.RemoveObjectOptions{}) != nil {
		log.Print("ECS temporary object removal failed")
	}
}

func (z *zosUploadStorage) sweepTransfers(ctx context.Context, now time.Time) {
	for obj := range z.client.ListObjects(ctx, z.bucket, minio.ListObjectsOptions{Prefix: jobTransferPrefix, Recursive: true}) {
		if obj.Err != nil {
			log.Print("ECS temporary object listing failed")
			return
		}
		if !obj.LastModified.IsZero() && now.Sub(obj.LastModified) >= jobTransferTTL {
			z.removeTransfer(ctx, obj.Key)
		}
	}
}

func (z *zosUploadStorage) runJobTransferCleanup(ctx context.Context) {
	tick := time.NewTicker(15 * time.Minute)
	defer tick.Stop()
	for ctx.Err() == nil {
		scan, cancel := context.WithTimeout(ctx, 2*time.Minute)
		z.sweepTransfers(scan, time.Now())
		cancel()
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// All copies are internal to ZOS. Pin the ETags from the authenticated SSH
// receipt so a still-valid PUT grant cannot race the final copy. Abort only
// the specific multipart upload started here, never any completed object.
func (z *zosUploadStorage) copyJobParts(ctx context.Context, key string, f jobRemoteFile, parts []minio.CopySrcOptions) error {
	metadata := map[string]string{"sha256": f.SHA256}
	if len(parts) == 1 {
		_, err := z.client.CopyObject(ctx, minio.CopyDestOptions{Bucket: z.bucket, Object: key, ReplaceMetadata: true, UserMetadata: metadata}, parts[0])
		return err
	}
	core := minio.Core{Client: z.client}
	opts := minio.PutObjectOptions{ContentType: "application/octet-stream", UserMetadata: metadata}
	id, err := core.NewMultipartUpload(ctx, z.bucket, key, opts)
	if err != nil {
		return err
	}
	completed := false
	defer func() {
		if !completed {
			cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
			defer cancel()
			if core.AbortMultipartUpload(cleanup, z.bucket, key, id) != nil {
				log.Print("ECS multipart abort failed")
			}
		}
	}()
	finished := make([]minio.CompletePart, 0, len(parts))
	for i, part := range parts {
		headers := map[string]string{"X-Amz-Copy-Source-If-Match": part.MatchETag}
		length := min(jobTransferPart, f.Size-int64(i)*jobTransferPart)
		p, err := core.CopyObjectPart(ctx, z.bucket, part.Object, z.bucket, key, id, i+1, 0, length, headers)
		if err != nil {
			return err
		}
		finished = append(finished, p)
	}
	_, err = core.CompleteMultipartUpload(ctx, z.bucket, key, id, finished, opts)
	completed = err == nil
	return err
}
