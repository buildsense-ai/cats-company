package server

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"regexp"
	"strconv"
	"time"

	"github.com/minio/minio-go/v7"
)

// This namespace is outside uploads/ and is never routed by HandleServeFile.
// The bucket must be private. Grants only allow a single fixed-size PUT.
const jobTransferPrefix = "catsco-transfer/ecs-v1/"
const jobTransferPart int64 = 256 << 20
const jobTransferTTL = time.Hour

var jobTransferKey = regexp.MustCompile(`^catsco-transfer/ecs-v1/[a-f0-9]{32}/[0-9]{3}$`)
var jobFinalKey = regexp.MustCompile(`^uploads/ecs-jobs/[a-f0-9]{32}/[a-f0-9]{64}$`)
var errJobTransfer = errors.New("private job transfer failed")

func (z *zosUploadStorage) directJobs() bool {
	return z.client != nil && z.client.EndpointURL().Scheme == "https"
}

// The verified host receives only temporary object grants on SSH stdin, never
// credentials or a write grant for the final key. Do not echo stderr or URLs.
func (h *ECSRentalHandler) transferJobObject(ctx context.Context, z *zosUploadStorage, t jobTarget, f jobRemoteFile, key string) error {
	if !jobFinalKey.MatchString(key) || !jobRemotePathValid(f.Path) || !jobRemoteDigest.MatchString(f.SHA256) || f.Size <= 0 || f.Size > jobRemoteFileMax {
		return errJobTransfer
	}
	prefix := jobTransferPrefix + generateSessionID() + "/"
	var urls []string
	var parts []minio.CopySrcOptions
	for off := int64(0); off < f.Size; off += jobTransferPart {
		name := fmt.Sprintf("%s%03d", prefix, len(parts))
		size := min(jobTransferPart, f.Size-off)
		headers := http.Header{"Content-Length": {strconv.FormatInt(size, 10)}}
		u, err := z.client.PresignHeader(ctx, http.MethodPut, z.bucket, name, 30*time.Minute, nil, headers)
		if err != nil || u.Scheme != "https" || u.Query().Get("X-Amz-SignedHeaders") != "content-length;host" {
			return errJobTransfer
		}
		urls = append(urls, u.String())
		parts = append(parts, minio.CopySrcOptions{Bucket: z.bucket, Object: name})
	}
	defer func() {
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
		defer cancel()
		for _, part := range parts {
			if cleanup.Err() != nil {
				break
			}
			z.removeTransfer(cleanup, part.Object)
		}
	}()
	runner := h.commandRunner
	if runner == nil {
		runner = runBoundedSSHCommand
	}
	input, err := json.Marshal([]any{f.Path, f.Size, jobTransferPart, urls})
	if err != nil {
		return errJobTransfer
	}
	// The shell argument is fixed code only, with no user-supplied literals.
	cmd := "python3 -ISB -X utf8 -c 'import base64;exec(base64.b64decode(\"" + base64.StdEncoding.EncodeToString([]byte(jobTransferScript)) + "\"))'"
	result, err := runner(ctx, t.host, t.password, t.fingerprint, cmd, rentalCommandOptions{Stdin: input, Timeout: 30 * time.Minute, MaxStdout: jobRemoteReplyMax, MaxStderr: 4096})
	var receipt struct {
		SHA   string
		ETags []string
	}
	if err != nil || result.Truncated || result.ExitCode != 0 || json.Unmarshal([]byte(result.Stdout), &receipt) != nil || receipt.SHA != f.SHA256 || len(receipt.ETags) != len(parts) {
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
	return nil
}

// Reuse the same O_NOFOLLOW/inode/version checks as the legacy SSH stream.
// No redirect following, no proxies, no whole-part buffers. ETags are checked
// against each single PUT's MD5; the manifest SHA-256 covers the entire stream.
const jobTransferScript = `import hashlib, http.client, json, os, stat, sys, urllib.parse
` + jobRemoteFiles + `
path, size, part_size, urls = json.load(sys.stdin)
sha = hashlib.sha256()
etags = []
remaining = size
left = 0
conn = None

def consume(data):
    global remaining, left, conn, md5
    if not left:
        u = urllib.parse.urlsplit(urls[len(etags)])
        if u.scheme != 'https':
            sys.exit(1)
        conn = http.client.HTTPSConnection(u.netloc, timeout=120)
        conn.putrequest('PUT', u.path + '?' + u.query)
        left = min(remaining, part_size)
        conn.putheader('Content-Length', str(left))
        conn.endheaders()
        md5 = hashlib.md5(usedforsecurity=False)
    if len(data) > left:
        sys.exit(1)
    conn.send(data)
    sha.update(data)
    md5.update(data)
    remaining -= len(data)
    left -= len(data)
    if not left:
        r = conn.getresponse()
        if r.status != 200 or r.getheader('ETag','').strip('"') != md5.hexdigest():
            sys.exit(1)
        etags.append(md5.hexdigest())
        conn.close()

transfer(path, consume, size)
if remaining or len(etags) != len(urls):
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
