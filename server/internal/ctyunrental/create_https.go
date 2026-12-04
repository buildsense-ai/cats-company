package ctyunrental

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/google/uuid"
)

const createInstanceURL = "https://ctecs-global.ctapi.ctyun.cn/v4/ecs/create-instance"

// Send the root credential and cloud-init host key directly over HTTPS. The
// CLI's string flags would expose both in the child process command line.
func postCreateInstance(ctx context.Context, body map[string]any, result any) error {
	accessKey := strings.TrimSpace(os.Getenv("CTYUN_AK"))
	secretKey := strings.TrimSpace(os.Getenv("CTYUN_SK"))
	if accessKey == "" || secretKey == "" {
		return ErrRejected
	}
	data, err := json.Marshal(body)
	if err != nil {
		return ErrRejected
	}
	ctx, cancel := context.WithTimeout(ctx, commandTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, createInstanceURL, bytes.NewReader(data))
	if err != nil {
		return ErrRejected
	}
	requestID, err := uuid.NewRandom()
	if err != nil {
		return ErrRejected
	}
	signCreateRequest(req, data, accessKey, secretKey, requestID.String(), time.Now())
	client := http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	response, err := client.Do(req)
	if err != nil {
		return errors.New("ctyun CreateEcsInstance: request failed")
	}
	defer response.Body.Close()
	var payload envelope
	if json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&payload) != nil {
		return errors.New("ctyun CreateEcsInstance: invalid response")
	}
	code := stringValue(payload.ErrorCode)
	status := stringValue(payload.StatusCode)
	if response.StatusCode == http.StatusOK && status == "900" {
		switch code {
		case "Openapi.Parameter.Error", "Unknown.Parameter.InvalidError", "Openapi.PatternCheck.NotValid", "Image.ImageCheck.NotFound":
			message := strings.ToLower(payload.Message + payload.Description)
			log.Printf("ECS rental create rejected: code=%s password_related=%t", code, strings.Contains(message, "password") || strings.Contains(message, "密码"))
			return ErrRejected
		}
	}
	if response.StatusCode != http.StatusOK || status != "800" || json.Unmarshal(payload.ReturnObj, result) != nil {
		return errors.New("ctyun CreateEcsInstance: order result unconfirmed")
	}
	return nil
}

func signCreateRequest(req *http.Request, body []byte, accessKey, secretKey, requestID string, now time.Time) {
	date := now.In(billingZone).Format("20060102T150405Z")
	digest := sha256.Sum256(body)
	signed := "ctyun-eop-request-id:" + requestID + "\neop-date:" + date + "\n\n\n" + hex.EncodeToString(digest[:])
	key := eopHMAC([]byte(secretKey), date)
	key = eopHMAC(key, accessKey)
	key = eopHMAC(key, date[:8])
	signature := base64.StdEncoding.EncodeToString(eopHMAC(key, signed))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("ctyun-eop-request-id", requestID)
	req.Header.Set("Eop-date", date)
	req.Header.Set("Eop-Authorization", accessKey+" Headers=ctyun-eop-request-id;eop-date Signature="+signature)
}

func eopHMAC(key []byte, value string) []byte {
	hash := hmac.New(sha256.New, key)
	_, _ = io.WriteString(hash, value)
	return hash.Sum(nil)
}
