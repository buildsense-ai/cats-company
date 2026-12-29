package server

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode"
)

// Search is a single, bounded relay call. No result URL is fetched by this server.
// Only titles and vetted links cross the UI boundary, never raw web snippets.
type curationSource struct {
	Title string `json:"title"`
	URL   string `json:"url"`
}
type curationExcerpt struct {
	Number  int    `json:"number"`
	Title   string `json:"title"`
	Site    string `json:"site"`
	Extract string `json:"extract"`
}

func cleanCurationText(s string, limit int) string {
	text := []rune(strings.Join(strings.Fields(s), " "))
	if len(text) > limit {
		text = text[:limit]
	}
	return string(text)
}

func curationLink(raw string) *url.URL {
	raw = strings.TrimSpace(raw)
	if len(raw) > 2048 || strings.Contains(raw, "\\") || strings.IndexFunc(raw, unicode.IsControl) >= 0 {
		return nil
	}
	u, err := url.Parse(raw)
	if err != nil {
		return nil
	}
	u.Fragment = ""
	u.RawFragment = ""
	checked, err := validatePushRelayURL(u.String())
	if err != nil {
		return nil
	}
	host := strings.ToLower(strings.TrimSuffix(checked.Hostname(), "."))
	// Results are external web pages, not IPs, single-label names, or local services.
	_, suffix, _ := strings.Cut(host, ".")
	if suffix == "" || net.ParseIP(host) != nil || strings.HasSuffix(host, ".internal") || strings.HasSuffix(host, ".localdomain") {
		return nil
	}
	tld := host[strings.LastIndexByte(host, '.')+1:]
	if len(tld) < 2 || tld[0] < 'a' || tld[0] > 'z' {
		return nil
	}
	checked.Host = host
	return checked
}

func searchCuration(ctx context.Context, client *http.Client, key, query string) ([]curationSource, []curationExcerpt, string) {
	base, err := url.Parse(relayBaseURL())
	if err != nil || base.Scheme != "https" || base.Host == "" || base.User != nil || base.RawQuery != "" || base.Fragment != "" {
		return nil, nil, "search_unavailable"
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	// Do not send the canvas, assistant identity, conversation or model prompt.
	data, _ := json.Marshal(map[string]any{"query": query, "count": 8, "need_content": false})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base.JoinPath("v1/tools/search").String(), bytes.NewReader(data))
	if err != nil {
		return nil, nil, "search_unavailable"
	}
	req.Header.Set("Authorization", "Bearer "+key)
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		if ctx.Err() == context.DeadlineExceeded {
			return nil, nil, "search_timeout"
		}
		return nil, nil, "search_unavailable"
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case 200:
	case 402, 429:
		return nil, nil, "search_limit"
	case 408, 504:
		return nil, nil, "search_timeout"
	default:
		return nil, nil, "search_unavailable"
	}
	var out struct {
		Results []struct{ Title, URL, Summary, Snippet string }
	}
	reader := json.NewDecoder(io.LimitReader(resp.Body, 512<<10))
	if reader.Decode(&out) != nil || out.Results == nil || reader.Decode(new(any)) != io.EOF {
		return nil, nil, "search_unavailable"
	}
	var sources []curationSource
	var excerpts []curationExcerpt
	seen := map[string]bool{}
	for _, hit := range out.Results {
		page := curationLink(hit.URL)
		title := cleanCurationText(hit.Title, 100)
		extract := cleanCurationText(hit.Summary, 350)
		if extract == "" {
			extract = cleanCurationText(hit.Snippet, 350)
		}
		if page == nil || title == "" || extract == "" || seen[page.String()] {
			continue
		}
		seen[page.String()] = true
		sources = append(sources, curationSource{Title: title, URL: page.String()})
		excerpts = append(excerpts, curationExcerpt{Number: len(sources), Title: title, Site: page.Hostname(), Extract: extract})
		if len(sources) == 5 {
			break
		}
	}
	if len(sources) == 0 {
		return nil, nil, "search_empty"
	}
	return sources, excerpts, ""
}
