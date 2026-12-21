// Package softwarecloud publishes software hub packages to private object storage.
// Bucket names must come from trusted publisher configuration. Provision private,
// dedicated buckets with public access blocked and scope each publisher identity
// to object operations under software/hub/ in those buckets only.
package softwarecloud

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss"
	osscred "github.com/aliyun/alibabacloud-oss-go-sdk-v2/oss/credentials"
	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
)

const (
	zosHost  = "huanan2.zos.ctyun.cn"
	maxSize  = 8 << 30
	partSize = 32 << 20
)

var (
	bucketPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$`)
	keyPattern    = regexp.MustCompile(`^software/hub/[0-9a-f]{64}/package\.bin$`)
	errKey        = errors.New("softwarecloud: invalid package key")
)

// Target binds one bucket to a fixed regional endpoint and a publisher identity.
type Target struct {
	bucket string
	zos    *minio.Core
	oss    *oss.Client
}

// Open reads only CATSCO_SOFTWARE_ZOS_ACCESS_KEY_ID / CATSCO_SOFTWARE_ZOS_SECRET_ACCESS_KEY
// or CATSCO_SOFTWARE_OSS_ACCESS_KEY_ID / CATSCO_SOFTWARE_OSS_ACCESS_KEY_SECRET.
// It makes no remote calls, including bucket ACL or policy queries.
func Open(region, bucket string) (*Target, error) {
	return open(region, bucket, &http.Transport{
		DialContext:           (&net.Dialer{Timeout: 15 * time.Second}).DialContext,
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: 2 * time.Minute,
		IdleConnTimeout:       90 * time.Second,
		DisableCompression:    true,
	})
}

func open(region, bucket string, transport http.RoundTripper) (*Target, error) {
	if !bucketPattern.MatchString(bucket) {
		return nil, errors.New("softwarecloud: invalid bucket")
	}
	t := &Target{bucket: bucket}
	switch region {
	case "cn-huanan-02":
		id := strings.TrimSpace(os.Getenv("CATSCO_SOFTWARE_ZOS_ACCESS_KEY_ID"))
		secret := strings.TrimSpace(os.Getenv("CATSCO_SOFTWARE_ZOS_SECRET_ACCESS_KEY"))
		if id == "" || secret == "" {
			return nil, errors.New("softwarecloud: missing ZOS publisher credentials")
		}
		client, err := minio.NewCore(zosHost, &minio.Options{
			Creds:  credentials.NewStaticV4(id, secret, ""),
			Secure: true, Region: region, BucketLookup: minio.BucketLookupPath,
			Transport:  pinnedTransport{zosHost, "/" + bucket + "/", transport},
			MaxRetries: 1,
		})
		if err != nil {
			return nil, errors.New("softwarecloud: ZOS initialization failed")
		}
		t.zos = client
	case "cn-hangzhou", "cn-shanghai":
		id := strings.TrimSpace(os.Getenv("CATSCO_SOFTWARE_OSS_ACCESS_KEY_ID"))
		secret := strings.TrimSpace(os.Getenv("CATSCO_SOFTWARE_OSS_ACCESS_KEY_SECRET"))
		if id == "" || secret == "" {
			return nil, errors.New("softwarecloud: missing OSS publisher credentials")
		}
		host := "oss-" + region + ".aliyuncs.com"
		client := &http.Client{Transport: pinnedTransport{bucket + "." + host, "/", transport}}
		cfg := new(oss.Config).WithRegion(region).WithEndpoint("https://" + host).
			WithSignatureVersion(oss.SignatureVersionV4).
			WithCredentialsProvider(osscred.NewStaticCredentialsProvider(id, secret)).
			WithLogLevel(oss.LogOff).WithEnabledRedirect(false).WithHttpClient(client).
			WithRetryMaxAttempts(1)
		t.oss = oss.NewClient(cfg)
	default:
		return nil, errors.New("softwarecloud: unsupported region")
	}
	return t, nil
}

// Reject redirects before either SDK (or its http.Client) can handle them.
type pinnedTransport struct {
	host, prefix string
	next         http.RoundTripper
}

func (p pinnedTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	key, ok := strings.CutPrefix(r.URL.EscapedPath(), p.prefix)
	if !ok || !keyPattern.MatchString(key) || r.URL.Scheme != "https" || r.URL.Host != p.host ||
		(r.Host != "" && r.Host != p.host) || r.URL.User != nil {
		if r.Body != nil {
			r.Body.Close()
		}
		return nil, errors.New("softwarecloud: invalid destination")
	}
	resp, err := p.next.RoundTrip(r)
	if err == nil && resp.StatusCode >= 300 && resp.StatusCode < 400 {
		resp.Body.Close()
		return nil, errors.New("softwarecloud: redirect refused")
	}
	return resp, err
}

// Never expose SDK errors: response bodies and signed request details can be echoed.
func failed(ctx context.Context, op string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	return errors.New("softwarecloud: " + op + " failed")
}

// Put uploads an immutable local file. The caller must verify the published
// size and digest by reading the object back before advertising it.
func (t *Target) Put(ctx context.Context, key, localPath string, size int64) error {
	if !keyPattern.MatchString(key) {
		return errKey
	}
	if size < 1 || size > maxSize {
		return errors.New("softwarecloud: invalid package size")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	file, err := os.Open(localPath)
	if err != nil {
		return errors.New("softwarecloud: cannot open package")
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() != size {
		return errors.New("softwarecloud: expected regular package file of declared size")
	}
	if size > partSize {
		return t.multipart(ctx, key, file, size)
	}
	body := io.NewSectionReader(file, 0, size)
	if t.zos != nil {
		_, err = t.zos.PutObject(ctx, t.bucket, key, body, size, "", "", zosOptions())
	} else {
		_, err = t.oss.PutObject(ctx, &oss.PutObjectRequest{
			Bucket: &t.bucket, Key: &key, Body: body, ContentLength: &size,
			ContentType: oss.Ptr("application/octet-stream"), Acl: oss.ObjectACLPrivate,
		})
	}
	if err != nil {
		return failed(ctx, "put")
	}
	return nil
}

func zosOptions() minio.PutObjectOptions {
	return minio.PutObjectOptions{
		ContentType:          "application/octet-stream",
		UserMetadata:         map[string]string{"X-Amz-Acl": "private"},
		DisableContentSha256: true, // fixed-length HTTPS PUT, not AWS streaming chunks
	}
}

// Get opens a package for read-back. The caller must close the returned body.
func (t *Target) Get(ctx context.Context, key string) (io.ReadCloser, error) {
	if !keyPattern.MatchString(key) {
		return nil, errKey
	}
	var body io.ReadCloser
	var size int64
	if t.zos != nil {
		r, info, _, err := t.zos.GetObject(ctx, t.bucket, key, minio.GetObjectOptions{})
		if err != nil {
			return nil, failed(ctx, "get")
		}
		body, size = r, info.Size
	} else {
		res, err := t.oss.GetObject(ctx, &oss.GetObjectRequest{Bucket: &t.bucket, Key: &key})
		if err != nil {
			return nil, failed(ctx, "get")
		}
		body, size = res.Body, res.ContentLength
	}
	if size < 1 || size > maxSize {
		body.Close()
		return nil, errors.New("softwarecloud: invalid response size")
	}
	return &packageBody{ctx, body}, nil
}

type packageBody struct {
	ctx  context.Context
	body io.ReadCloser
}

func (b *packageBody) Read(p []byte) (int, error) {
	n, err := b.body.Read(p)
	if err != nil && err != io.EOF {
		return n, failed(b.ctx, "read")
	}
	return n, err
}

func (b *packageBody) Close() error {
	if b.body.Close() != nil {
		return failed(b.ctx, "close")
	}
	return nil
}

// Delete removes exactly one software hub package, never a prefix or other key.
func (t *Target) Delete(ctx context.Context, key string) error {
	if !keyPattern.MatchString(key) {
		return errKey
	}
	var err error
	if t.zos != nil {
		err = t.zos.RemoveObject(ctx, t.bucket, key, minio.RemoveObjectOptions{})
	} else {
		_, err = t.oss.DeleteObject(ctx, &oss.DeleteObjectRequest{Bucket: &t.bucket, Key: &key})
	}
	if err != nil {
		return failed(ctx, "delete")
	}
	return nil
}
