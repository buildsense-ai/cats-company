package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

type fileBindingFixture struct {
	*openBindingFixture
	files   *FileOpenBindingHandler
	uploads *UploadHandler
	fileHub *Hub
	source  *types.Message
}

func newFileBindingFixture(t *testing.T, topic string) *fileBindingFixture {
	t.Helper()
	parent := newOpenBindingFixture(t)
	db := &fileAnnotationBrowserStore{parent.db}
	hub := NewHub(db, nil)
	uploads := parent.bindings.uploads
	messages := NewMessageHandler(db, hub)
	files := NewFileOpenBindingHandler(hub, messages, uploads)
	files.now = func() time.Time { return parent.now }
	auth := JWTAuthMiddlewareWithDB(db)
	parent.mux.HandleFunc("POST /api/files/open-bindings", auth(files.HandleOpenBinding))
	parent.mux.HandleFunc("POST /api/files/annotations", auth(files.HandleAnnotations))
	parent.mux.HandleFunc("DELETE /api/files/open-bindings/{open_ref}", auth(files.HandleRevoke))
	source := &types.Message{ID: 1, TopicID: topic, FromUID: 9, MsgType: "image", ContentBlocks: []types.ContentBlock{{Type: "image", Payload: map[string]interface{}{"name": "diagram.png", "url": "/uploads/images/key.png", "file_key": "key.png", "mime_type": "image/png", "size": 120}}}}
	parent.db.durable = append(parent.db.durable, source)
	return &fileBindingFixture{parent, files, uploads, hub, source}
}

func (f *fileBindingFixture) openFile(t *testing.T) (string, map[string]interface{}) {
	t.Helper()
	result := f.request(t, http.MethodPost, "/api/files/open-bindings", f.token, map[string]interface{}{"topic_id": f.source.TopicID, "message_id": f.source.ID, "attachment_index": 0}, 200)
	return result["open_ref"].(string), result["source"].(map[string]interface{})
}

func fileTestDocument(source map[string]interface{}, kind string, target map[string]interface{}) map[string]interface{} {
	return map[string]interface{}{"contract_version": FileAnnotationsContractV1, "source": source, "annotations": []interface{}{map[string]interface{}{"id": "fa_test", "kind": kind, "body": "请调整这里", "target": target}}}
}

func fileTestSubmit(ref string, document map[string]interface{}) map[string]interface{} {
	return map[string]interface{}{"open_ref": ref, "client_msg_id": "file-comment-1", "file_annotations": document}
}

func fileTestRect() map[string]interface{} {
	return map[string]interface{}{"rect": map[string]interface{}{"x": 0.1, "y": 0.2, "width": 0.3, "height": 0.4}}
}

func TestFileBindingDurabilityAndRetry(t *testing.T) {
	f := newFileBindingFixture(t, "p2p_7_9")
	ref, source := f.openFile(t)
	document := fileTestDocument(source, "image", fileTestRect())
	body := fileTestSubmit(ref, document)
	first := f.request(t, "POST", "/api/files/annotations", f.token, body, 200)
	f.now = f.now.Add(time.Second)
	retry := f.request(t, "POST", "/api/files/annotations", f.token, body, 200)
	if first["seq_id"] != retry["seq_id"] || len(f.db.durable) != 2 {
		t.Fatalf("retry created another message: first=%v retry=%v count=%d", first["seq_id"], retry["seq_id"], len(f.db.durable))
	}
	saved := f.db.durable[1]
	if saved.TopicID != "p2p_7_9" || saved.FromUID != 7 || saved.Metadata[fileAnnotationsMetadataKey] == nil {
		t.Fatalf("wrong durable message: %+v", saved)
	}
	raw, _ := json.Marshal(saved.Metadata)
	if strings.Contains(string(raw), "fob_") || strings.Contains(string(raw), "fingerprint") || strings.Contains(string(raw), "trusted") {
		t.Fatal("ephemeral authority leaked into durable metadata")
	}
	if !strings.Contains(saved.Content, "请调整这里") {
		t.Fatal("server did not render comment text")
	}
	botContext := f.fileHub.fileAnnotationAgentContext(7, 9, saved.TopicID, saved.Metadata)
	if botContext == nil || !strings.Contains(botContext["summary"].(string), "区域") {
		t.Fatal("bot cannot read target")
	}
	botRead := f.fileHub.historyMessageDataForRecipient(9, saved)
	if !strings.Contains(normalizeContentText(botRead.Content), "/uploads/images/key.png") {
		t.Fatal("plain text-only readers lost source reference")
	}
	if f.fileHub.fileAnnotationAgentContext(7, 7, saved.TopicID, saved.Metadata) != nil {
		t.Fatal("human received bot-only context")
	}
}

func TestFileBindingBatchSingleMessageAndAgentDelivery(t *testing.T) {
	f := newFileBindingFixture(t, "p2p_7_9")
	ref, source := f.openFile(t)
	doc := fileTestDocument(source, "image", fileTestRect())
	doc["supplement"] = "统一检查术语"
	doc["annotations"] = []interface{}{
		map[string]interface{}{"id": "fa_a", "kind": "image", "target": fileTestRect(), "body": strings.Repeat("甲", 1450)},
		map[string]interface{}{"id": "fa_b", "kind": "image", "target": fileTestRect(), "body": "仅文字"},
		map[string]interface{}{"id": "fa_c", "kind": "image", "target": fileTestRect(), "body": "最后一条"},
	}
	image := func(id, role string) types.ContentBlock {
		b := f.uploadScreenshot(t, f.token, role, 32, 16, false)
		b.Payload["annotation_id"] = id
		return b
	}
	body := fileTestSubmit(ref, doc)
	body["content_blocks"] = []types.ContentBlock{
		image("fa_c", "crop"), image("fa_a", "full"), {Type: "text", Text: "ignored independent text"},
		image("fa_c", "full"), image("fa_a", "crop"),
	}
	agent := &Client{uid: 9, accountType: types.AccountBot, send: make(chan []byte, 8)}
	f.fileHub.addClient(agent)
	first := f.request(t, "POST", "/api/files/annotations", f.token, body, 200)
	retry := f.request(t, "POST", "/api/files/annotations", f.token, body, 200)
	if len(f.db.durable) != 2 || first["seq_id"] != retry["seq_id"] {
		t.Fatalf("expected the original plus one batch, got %d messages", len(f.db.durable))
	}
	if len(agent.send) != 1 {
		t.Fatalf("expected one live delivery including retry, got %d", len(agent.send))
	}
	var delivered ServerMessage
	if err := json.Unmarshal(<-agent.send, &delivered); err != nil {
		t.Fatal(err)
	}
	saved := f.db.durable[1]
	if len(saved.ContentBlocks) != 5 || !strings.Contains(saved.ContentBlocks[0].Text, "最后一条") ||
		strings.Contains(saved.ContentBlocks[0].Text, "ignored independent text") {
		t.Fatal("expected one server-rendered text block and four images")
	}
	for i, id := range []string{"fa_a", "fa_a", "fa_c", "fa_c"} {
		p := saved.ContentBlocks[i+1].Payload
		if p["annotation_id"] != id || p["screenshot_role"] != []string{"full", "crop"}[i%2] {
			t.Fatalf("misplaced screenshot %d: %v", i, p)
		}
	}
	read := f.fileHub.historyMessageDataForRecipient(9, saved)
	for route, blocks := range map[string][]types.ContentBlock{"live": delivered.Data.ContentBlocks, "history": read.ContentBlocks} {
		var images []string
		for _, block := range blocks {
			if block.Type == "image" {
				id, _ := block.Payload["annotation_id"].(string)
				role, _ := block.Payload["screenshot_role"].(string)
				images = append(images, id+"/"+role)
			}
		}
		if strings.Join(images, ",") != "fa_a/full,fa_a/crop,fa_c/full,fa_c/crop" {
			t.Fatalf("%s image order: %v", route, images)
		}
	}
	for route, text := range map[string]string{"live": xiaoBaEquivalentUserInput(delivered.Data), "history": normalizeContentText(read.Content)} {
		for _, want := range []string{"仅文字", "最后一条", "统一检查术语", "对应批注 [1]、[3]"} {
			if strings.Count(text, want) != 1 {
				t.Fatalf("%s agent message should contain %q exactly once", route, want)
			}
		}
	}
}

func TestFileBindingBatchRejectsInvalidEvidenceBeforePublishing(t *testing.T) {
	f := newFileBindingFixture(t, "p2p_7_9")
	ref, source := f.openFile(t)
	doc := fileTestDocument(source, "image", fileTestRect())
	doc["annotations"] = append(doc["annotations"].([]interface{}),
		map[string]interface{}{"id": "fa_b", "kind": "image", "target": fileTestRect(), "body": "第二条"})
	full := f.uploadScreenshot(t, f.token, "full", 32, 16, false)
	crop := f.uploadScreenshot(t, f.token, "crop", 16, 8, false)
	full.Payload["annotation_id"], crop.Payload["annotation_id"] = "fa_test", "fa_test"
	next := f.uploadScreenshot(t, f.token, "full", 32, 16, false)
	next.Payload["annotation_id"] = "fa_b"
	bad := f.uploadScreenshot(t, f.token, "crop", 16, 8, false)
	t.Run("incomplete last pair", func(t *testing.T) {
		body := fileTestSubmit(ref, doc)
		body["content_blocks"] = []types.ContentBlock{full, crop, next}
		f.request(t, "POST", "/api/files/annotations", f.token, body, 400)
		if len(f.db.durable) != 1 {
			t.Fatal("the valid prefix was published")
		}
	})
	for _, tc := range []struct {
		name string
		id   string
		key  interface{}
	}{
		{"untagged", "", bad.Payload["file_key"]},
		{"unknown selection", "fa_missing", bad.Payload["file_key"]},
		{"duplicate upload", "fa_b", crop.Payload["file_key"]},
		{"invalid upload", "fa_b", "missing.jpg"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if tc.id != "" {
				bad.Payload["annotation_id"] = tc.id
			}
			bad.Payload["file_key"] = tc.key
			body := fileTestSubmit(ref, doc)
			body["content_blocks"] = []types.ContentBlock{full, crop, next, bad}
			f.request(t, "POST", "/api/files/annotations", f.token, body, 400)
			if len(f.db.durable) != 1 {
				t.Fatal("the valid prefix was published")
			}
		})
	}
}

func TestFileBindingRejectsWrongActorSessionSourceAndRevocation(t *testing.T) {
	for _, scenario := range []string{"actor", "session", "source", "changed", "revoked", "expired", "removed"} {
		t.Run(scenario, func(t *testing.T) {
			f := newFileBindingFixture(t, "p2p_7_9")
			ref, source := f.openFile(t)
			body := fileTestSubmit(ref, fileTestDocument(source, "image", fileTestRect()))
			token := f.token
			switch scenario {
			case "actor":
				token = f.otherActor
			case "session":
				token = f.otherSession
			case "source":
				source["message_id"] = float64(2)
			case "changed":
				f.source.ContentBlocks[0].Payload["name"] = "replacement.png"
			case "revoked":
				f.request(t, "DELETE", "/api/files/open-bindings/"+ref, f.token, nil, 204)
			case "expired":
				f.now = f.now.Add(fileOpenBindingTTL + time.Second)
			case "removed":
				f.db.durable = nil
			}
			f.request(t, "POST", "/api/files/annotations", token, body, 403)
			expected := 1
			if scenario == "removed" {
				expected = 0
			}
			if len(f.db.durable) != expected {
				t.Fatal("rejected binding persisted a message")
			}
		})
	}
}

func TestFileBindingCannotBeForgedThroughOrdinaryMessage(t *testing.T) {
	f := newFileBindingFixture(t, "p2p_7_9")
	_, source := f.openFile(t)
	metadata := map[string]interface{}{fileAnnotationsMetadataKey: fileTestDocument(source, "image", fileTestRect()), "catsco_file_annotations_trusted": true}
	f.request(t, "POST", "/api/messages/send", f.token, map[string]interface{}{"topic_id": "p2p_7_9", "type": "text", "content": "unbound comment", "metadata": metadata, "fileAnnotationsTrusted": true}, 400)
	if len(f.db.durable) != 1 {
		t.Fatal("generic client forged bound metadata")
	}
	// The WebSocket path cannot set the private field either; shared validation
	// also rejects a decoded client document independently of HTTP prechecks.
	_, _, err := f.fileHub.validateFileAnnotationsMetadata(7, "p2p_7_9", metadata, false)
	if err == nil {
		t.Fatal("shared ingress trusted client metadata")
	}
}

func TestFileBindingGroupsUseOrdinaryDelivery(t *testing.T) {
	f := newFileBindingFixture(t, "grp_2")
	f.db.groupMembers["2:7"], f.db.groupMembers["2:9"], f.db.groupMembers["2:11"] = true, true, true
	f.db.groups[2] = &types.Group{ID: 2, AgentIDs: []int64{9, 11}}
	f.db.members[2] = []*types.GroupMember{{UserID: 7}, {UserID: 9, IsBot: true}, {UserID: 11, IsBot: true}}
	ref, source := f.openFile(t)
	f.request(t, "POST", "/api/files/annotations", f.token, fileTestSubmit(ref, fileTestDocument(source, "image", fileTestRect())), 200)
	saved := f.db.durable[1]
	if saved.Metadata["mentions"] != nil || saved.Metadata["mention_all"] != nil {
		t.Fatal("file comments invented mentions")
	}
	for _, block := range saved.ContentBlocks {
		if block.Payload != nil && block.Payload["mentions"] != nil {
			t.Fatal("file comments invented structured mentions")
		}
	}
	for _, uid := range []int64{9, 11} {
		if f.fileHub.fileAnnotationAgentContext(7, uid, "grp_2", saved.Metadata) == nil {
			t.Fatalf("authorized bot %d lost context", uid)
		}
	}
	f.db.groupMuted["2:7"] = true
	f.request(t, "POST", "/api/files/annotations", f.token, fileTestSubmit(ref, fileTestDocument(source, "image", fileTestRect())), 403)
}

func TestFileAnnotationZeroCoordinatesRoundTrip(t *testing.T) {
	for _, kind := range []string{"video", "text"} {
		target := fileTestRect()
		if kind == "video" {
			target["time_seconds"] = 0
		} else {
			target = map[string]interface{}{"start": 0, "end": 4, "quote": "你好😀", "line_start": 1, "line_end": 1}
		}
		source := map[string]interface{}{"topic_id": "p2p_7_9", "message_id": 1, "attachment_index": 0, "name": "file.txt", "url": "/uploads/files/key.txt", "file_key": "key.txt", "type": "file", "mime_type": "text/plain", "size": 12, "version": strings.Repeat("a", 64)}
		document, err := normalizeFileAnnotations(fileTestDocument(source, kind, target))
		if err != nil {
			t.Fatal(err)
		}
		stored, err := document.restamped()
		if err != nil {
			t.Fatal(err)
		}
		annotations := stored["annotations"].([]interface{})
		got := annotations[0].(map[string]interface{})["target"].(map[string]interface{})
		key := "start"
		if kind == "video" {
			key = "time_seconds"
		}
		if value, ok := got[key]; !ok || value != float64(0) {
			t.Fatalf("lost %s=0: %v", key, got)
		}
		if _, err = normalizeFileAnnotations(stored); err != nil {
			t.Fatalf("stored document not replayable: %v", err)
		}
	}
}

func TestFileAnnotationQuoteUsesBrowserUTF16AndBOM(t *testing.T) {
	uploads := NewUploadHandler(t.TempDir(), "/uploads")
	key := "20261009_00000000000000000000000000000001.ts"
	dir := filepath.Join(uploads.baseDir, "files")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, key), []byte("\ufeff你好😀世界\n第二行"), 0600); err != nil {
		t.Fatal(err)
	}
	source := fileAnnotationSource{FileKey: key}
	good := fileAnnotationTarget{Start: 0, End: 4, Quote: "你好😀", LineStart: 1, LineEnd: 1}
	if err := uploads.verifyFileTextQuote(context.Background(), source, good); err != nil {
		t.Fatalf("browser selection failed: %v", err)
	}
	good.Quote = "错误文本"
	if uploads.verifyFileTextQuote(context.Background(), source, good) == nil {
		t.Fatal("mismatched quote was accepted")
	}
}

func TestFileAnnotationReplayRequiresCurrentSource(t *testing.T) {
	f := newFileBindingFixture(t, "p2p_7_9")
	ref, source := f.openFile(t)
	f.request(t, "POST", "/api/files/annotations", f.token, fileTestSubmit(ref, fileTestDocument(source, "image", fileTestRect())), 200)
	saved := f.db.durable[1]
	valid := f.fileHub.historyMessageDataForRecipient(9, saved)
	if valid.Metadata["file_annotations_context"] == nil || !strings.Contains(normalizeContentText(valid.Content), "文件引用：") {
		t.Fatal("valid history lost readable source")
	}
	f.source.ContentBlocks[0].Payload["name"] = "replacement.png"
	stale := f.fileHub.historyMessageDataForRecipient(9, saved)
	if stale.Metadata[fileAnnotationsMetadataKey] != nil || stale.Metadata["file_annotations_context"] != nil || strings.Contains(normalizeContentText(stale.Content), "[文件批注上下文]") {
		t.Fatal("stale source remained authoritative in bot replay")
	}
	human := f.fileHub.historyMessageDataForRecipient(7, saved)
	if human.Metadata[fileAnnotationsMetadataKey] == nil || saved.Metadata[fileAnnotationsMetadataKey] == nil {
		t.Fatal("read filtering mutated human history or persistence")
	}
}

func TestFileAnnotationDeliversOriginalPDFToAgent(t *testing.T) {
	t.Setenv("CATSCO_PUBLIC_BASE_URL", "https://files.example.test")
	f := newFileBindingFixture(t, "p2p_7_9")
	const key = "20261204_00000000000000000000000000000001.pdf"
	const path = "/uploads/files/" + key
	const originalURL = "https://files.example.test" + path
	const originalBytes = "%PDF-1.4\nsynthetic original bytes\n%%EOF"
	dir := filepath.Join(f.uploads.baseDir, "files")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, key), []byte(originalBytes), 0600); err != nil {
		t.Fatal(err)
	}
	f.source.MsgType = "file"
	f.source.ContentBlocks[0] = types.ContentBlock{Type: "file", Payload: map[string]interface{}{
		"name": "report.pdf", "url": path, "file_key": key, "mime_type": "application/pdf", "size": len(originalBytes),
	}}
	ref, source := f.openFile(t)
	target := fileTestRect()
	target["page"] = 2
	f.request(t, "POST", "/api/files/annotations", f.token, fileTestSubmit(ref, fileTestDocument(source, "pdf", target)), 200)
	saved := f.db.durable[1]
	// The screenshots remain ordinary evidence when the original is added.
	saved.ContentBlocks = []types.ContentBlock{
		{Type: "image", Payload: map[string]interface{}{"name": "file-full.jpg", "screenshot_role": "full"}},
		{Type: "image", Payload: map[string]interface{}{"name": "file-crop.jpg", "screenshot_role": "crop"}},
	}
	payload := &normalizedMessagePayload{
		DisplayType: "text", StoredType: "text", DisplayContent: decodeStoredContent(saved.Content),
		ContentBlocks: saved.ContentBlocks, Metadata: saved.Metadata,
	}
	for route, read := range map[string]*MsgServerData{
		"live":    f.fileHub.messageForRecipient(7, 9, saved.TopicID, 0, payload, saved.ID).Data,
		"history": f.fileHub.historyMessageDataForRecipient(9, saved),
	} {
		t.Run(route, func(t *testing.T) {
			files, images := 0, 0
			for _, block := range read.ContentBlocks {
				switch block.Type {
				case "file":
					files++
					if block.Payload["url"] != originalURL || block.Payload["mime_type"] != "application/pdf" || block.Payload["file_key"] != key {
						t.Fatalf("incorrect original attachment: %v", block.Payload)
					}
					response := httptest.NewRecorder()
					f.uploads.HandleServeFile(response, httptest.NewRequest(http.MethodGet, block.Payload["url"].(string), nil))
					if response.Code != http.StatusOK || response.Body.String() != originalBytes {
						t.Fatalf("original attachment did not resolve to the original bytes: status=%d", response.Code)
					}
				case "image":
					images++
				}
			}
			content := normalizeContentText(read.Content)
			if files != 1 || images != 2 || !strings.Contains(content, originalURL) ||
				!strings.Contains(content, "read_file") || !strings.Contains(content, "page=2") {
				t.Fatalf("lost original, evidence, or target: files=%d images=%d content=%s", files, images, content)
			}
		})
	}
	human := f.fileHub.historyMessageDataForRecipient(7, saved)
	if len(human.ContentBlocks) != 2 || len(saved.ContentBlocks) != 2 || human.Metadata["file_annotations_context"] != nil {
		t.Fatal("original attachment was added to the human or stored copy")
	}
	if fileAnnotationOriginalURL("https://unrelated.example.test"+path) != "" ||
		fileAnnotationOriginalURL(path+"?download=1") != "" {
		t.Fatal("unverified addresses can be fetched by the agent")
	}
}

func TestFileBindingRejectsInconsistentFileKey(t *testing.T) {
	f := newFileBindingFixture(t, "p2p_7_9")
	f.source.ContentBlocks[0].Payload["file_key"] = "other.png"
	f.request(t, "POST", "/api/files/open-bindings", f.token, map[string]interface{}{"topic_id": f.source.TopicID, "message_id": 1, "attachment_index": 0}, 404)
}
