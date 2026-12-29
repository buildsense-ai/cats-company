package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// This is the entire client-visible selection. Credentials and paths never go
// into report JSON, browser requests, logs or error messages.
type annualModelInfo struct {
	Name     string `json:"name"`
	Kind     string `json:"kind"`
	Revision int64  `json:"revision"`
	Host     string `json:"host,omitempty"`
	Billing  string `json:"billing,omitempty"`
}
type annualWriter struct {
	info  annualModelInfo
	write func(context.Context, []annualMoment) (annualText, error)
}

var (
	errAnnualAccess   = errors.New("annual model unavailable")
	errAnnualQuota    = errors.New("annual model busy or quota unavailable")
	errAnnualResponse = errors.New("invalid annual model response")
)

var annualRelayClient = &http.Client{Timeout: annualJobTimeout, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

// Reuse the public HTTPS transport: resolve and validate actual dial targets,
// no proxy, no redirects. A custom key can only go to its own configured host.
var annualCustomClient = newPushHTTPClientWithNetwork(net.DefaultResolver.LookupIPAddr, (&net.Dialer{Timeout: 10 * time.Second}).DialContext, annualJobTimeout)

type annualActiveModel func(bot, owner int64) (DeviceModelStatus, bool)

func (h *BotModelConfigHandler) annualWriter(ctx context.Context, owner, bot int64, active annualActiveModel) (*annualWriter, error) {
	if h == nil || h.owners == nil || h.models == nil || owner <= 0 || bot <= 0 {
		return nil, nil
	}
	actual, err := h.owners.GetBotOwner(bot)
	if err != nil || owner != actual {
		return nil, nil
	}
	cfg, err := h.models.GetBotModelConfig(bot)
	if err != nil {
		return nil, err
	}
	if cfg != nil && cfg.Kind == botModelKindCustom {
		custom, err := h.decryptCustomModel(bot, cfg.CustomCiphertext)
		if err != nil {
			return nil, errAnnualAccess
		}
		u, err := validatePushRelayURL(custom.APIBase)
		if err != nil || u.RawQuery != "" || u.ForceQuery {
			return nil, nil
		}
		return &annualWriter{
			info: annualModelInfo{Kind: botModelKindCustom, Name: custom.Model, Host: u.Host, Revision: cfg.Revision},
			write: func(ctx context.Context, m []annualMoment) (annualText, error) {
				return requestAnnual(ctx, annualCustomClient, custom.APIBase, custom.Protocol, custom.Model, custom.APIKey, m)
			},
		}, nil
	}
	if botModelConfigIsConfigured(cfg) && (cfg.Kind == "" || cfg.Kind == botModelKindCatalog) {
		return h.annualRelayWriter(owner, h.runtimeDescriptorForCatalogModel(ctx, bot, cfg.ModelID), annualModelInfo{Kind: botModelKindCatalog, Revision: cfg.Revision})
	}
	// Match the task composer for device-managed assistants. Only use an
	// applied relay identity after checking ownership above. A local custom
	// model cannot supply a key to this service.
	if active != nil {
		status, ok := active(bot, owner)
		if ok && status.Source == "relay" {
			runtime := h.runtimeDescriptorForCatalogModel(ctx, bot, status.Model)
			if runtime != nil {
				allowed, e := h.catalogModelAllowed(ctx, owner, runtime.CatalogModelID)
				if e != nil {
					return nil, e
				}
				if allowed {
					return h.annualRelayWriter(owner, runtime, annualModelInfo{Kind: "device"})
				}
			}
		}
	}
	return nil, nil
}

// A shared or unset assistant never supplies credentials. Offer the signed-in
// user's catalog as a separate, explicitly selected, one-letter choice.
func (h *BotModelConfigHandler) annualChoices(ctx context.Context, owner int64) ([]*annualWriter, string) {
	if h == nil || owner <= 0 || h.relayAdmin == nil {
		return nil, "暂时无法读取账号模型，请稍后重新查收。"
	}
	items, notice := h.catalogWithUsage(ctx, owner, false)
	var choices []*annualWriter
	for _, item := range items {
		if !item.Available || item.Runtime == nil {
			continue
		}
		w, err := h.annualRelayWriter(owner, item.Runtime, annualModelInfo{Kind: "account", Billing: item.BillingMode})
		if err != nil {
			return nil, "暂时无法连接账号模型，请稍后重新查收。"
		}
		if w != nil {
			choices = append(choices, w)
		}
	}
	return choices, notice
}

func (h *BotModelConfigHandler) annualRelayWriter(owner int64, runtime *botModelRuntimeDescriptor, info annualModelInfo) (*annualWriter, error) {
	if h.relayAdmin == nil || runtime == nil {
		return nil, nil
	}
	protocol := "anthropic"
	base := relayEnv("CATS_RELAY_ANTHROPIC_BASE_URL", relayBaseURL()+"/anthropic")
	if runtime.Provider == "openai" {
		protocol = "openai-" + runtime.OpenAIAPIMode
		base = relayEnv("CATS_RELAY_OPENAI_BASE_URL", relayBaseURL()+"/v1")
	}
	u, err := url.Parse(base)
	if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return nil, errAnnualAccess
	}
	info.Name = runtime.Model
	return &annualWriter{
		info: info,
		write: func(ctx context.Context, m []annualMoment) (annualText, error) {
			allowed, err := h.catalogModelAllowed(ctx, owner, runtime.CatalogModelID)
			if err != nil || !allowed {
				return annualText{}, errAnnualAccess
			}
			var key relayKeyResponse
			err = h.relayAdmin.Do(ctx, http.MethodPost, fmt.Sprintf("/internal/users/%d/key/reveal", owner), nil, &key)
			if err != nil || !key.Configured || key.Key == nil || key.Key.State != "active" || strings.TrimSpace(key.Key.Key) == "" {
				return annualText{}, errAnnualAccess
			}
			return requestAnnual(ctx, annualRelayClient, base, protocol, runtime.Model, key.Key.Key, m)
		},
	}, nil
}

func requestAnnual(ctx context.Context, client *http.Client, base, protocol, model, key string, m []annualMoment) (annualText, error) {
	var empty annualText
	if len(m) == 0 || len(m[0].Date) < 4 || key == "" || model == "" {
		return empty, errAnnualAccess
	}
	prompt := strings.ReplaceAll(annualPrompt, "2026", m[0].Date[:4])
	data, err := json.Marshal(m)
	if err != nil {
		return empty, errAnnualResponse
	}
	body := map[string]any{"model": model, "stream": false}
	user := map[string]string{"role": "user", "content": string(data)}
	base = strings.TrimRight(base, "/")
	var endpoint string
	switch protocol {
	case "anthropic":
		endpoint = strings.TrimSuffix(base, "/v1") + "/v1/messages"
		body["system"] = prompt
		body["messages"] = []map[string]string{user}
		body["max_tokens"] = 8192
	case "openai-chat-completions":
		endpoint = base + "/chat/completions"
		body["messages"] = []map[string]string{{"role": "system", "content": prompt}, user}
		body["max_tokens"] = 8192
	case "openai-responses":
		endpoint = base + "/responses"
		body["instructions"] = prompt
		body["input"] = string(data)
		body["max_output_tokens"] = 8192
		body["store"] = false
	default:
		return empty, errAnnualAccess
	}
	encoded, err := json.Marshal(body)
	if err != nil {
		return empty, errAnnualResponse
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(encoded))
	if err != nil {
		return empty, errAnnualAccess
	}
	req.Header.Set("Content-Type", "application/json")
	if protocol == "anthropic" {
		req.Header.Set("anthropic-version", "2023-06-01")
		req.Header.Set("x-api-key", key)
	} else {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	resp, err := client.Do(req)
	if err != nil {
		return empty, errAnnualResponse
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case 401, 403:
		return empty, errAnnualAccess
	case 402, 429:
		return empty, errAnnualQuota
	case 200:
	default:
		return empty, errAnnualResponse
	}
	type block struct{ Type, Text string }
	var answer struct {
		StopReason string `json:"stop_reason"`
		Content    []block
		Choices    []struct {
			Finish  string `json:"finish_reason"`
			Message struct{ Content string }
		}
		Status string
		Output []struct {
			Type    string
			Content []block
		}
	}
	if json.NewDecoder(io.LimitReader(resp.Body, 512<<10)).Decode(&answer) != nil {
		return empty, errAnnualResponse
	}
	var text strings.Builder
	switch protocol {
	case "anthropic":
		if answer.StopReason != "end_turn" && answer.StopReason != "stop_sequence" {
			return empty, errAnnualResponse
		}
		for _, part := range answer.Content {
			if part.Type == "text" {
				text.WriteString(part.Text)
			}
		}
	case "openai-chat-completions":
		if len(answer.Choices) != 1 || answer.Choices[0].Finish != "stop" {
			return empty, errAnnualResponse
		}
		text.WriteString(answer.Choices[0].Message.Content)
	case "openai-responses":
		if answer.Status != "completed" {
			return empty, errAnnualResponse
		}
		for _, msg := range answer.Output {
			if msg.Type == "message" {
				for _, part := range msg.Content {
					if part.Type == "output_text" {
						text.WriteString(part.Text)
					}
				}
			}
		}
	}
	return annualPages(text.String())
}
