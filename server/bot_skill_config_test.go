package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/openchat/openchat/server/store/types"
)

const testSkillHash = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

func newBotSkillDefinitionTestHandler() (*BotDefinitionHandler, *botDefinitionTestStore) {
	db := &botDefinitionTestStore{
		owners: map[int64]int64{43: 7},
		configs: map[int64]*types.BotConfig{
			43: {UserID: 43, OwnerID: 7, SkillsVisibility: types.BotSkillsOwner},
		},
		friends: map[[2]int64]bool{},
		records: map[int64]*types.BotDefinitionRecord{
			43: {
				Definition: types.BotDefinition{
					Schema: types.BotDefinitionSchema,
					BotID:  "43",
					Model:  types.BotDefinitionModel{Kind: "catalog", ModelID: "minimax-m3"},
					Prompt: &types.BotPromptDefinition{Selected: "default"},
					Skills: []types.BotSkillRef{},
				},
				Runtime: types.BotDefinitionRuntime{DesiredRevision: 2},
				Exists:  true,
			},
		},
	}
	models := &botModelConfigTestStore{owners: db.owners, models: map[int64]*types.BotModelConfig{}}
	return NewBotDefinitionHandler(db, db, models, NewBotModelConfigHandler(db, models)), db
}

func TestBotSkillResponsesExposeServerAdditionDate(t *testing.T) {
	handler, db := newBotSkillDefinitionTestHandler()
	db.records[43].Definition.Skills = []types.BotSkillRef{{Source: "skillhub", SkillID: "catsco/example", Version: "1.0.0", ContentHash: testSkillHash}}
	const addedAt = "2026-11-10T06:00:00.123456789Z"
	db.records[43].SkillAddedAt = map[string]string{"catsco/example": addedAt}
	for _, viewer := range []bool{false, true} {
		req := httptest.NewRequest(http.MethodGet, "/api/agents/skills?uid=43", nil)
		req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
		response := httptest.NewRecorder()
		if viewer {
			handler.HandleViewerSkills(response, req)
		} else {
			handler.writeSkills(response, req, 43, db.records[43], false)
		}
		if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"addedAt":"`+addedAt+`"`) {
			t.Fatalf("viewer=%v: %d %s", viewer, response.Code, response.Body.String())
		}
		if viewer && strings.Contains(response.Body.String(), "contentHash") {
			t.Fatal("viewer hash leaked")
		}
	}
}

func TestBotDefinitionViewerSkillsRespectVisibilityAndRedactDefinition(t *testing.T) {
	tests := []struct {
		name       string
		viewerUID  int64
		visibility types.BotSkillsVisibility
		friend     bool
		wantStatus int
	}{
		{name: "owner", viewerUID: 7, visibility: types.BotSkillsOwner, wantStatus: http.StatusOK},
		{name: "authorized friend", viewerUID: 8, visibility: types.BotSkillsAuthorized, friend: true, wantStatus: http.StatusOK},
		{name: "authorized non-friend", viewerUID: 8, visibility: types.BotSkillsAuthorized, wantStatus: http.StatusForbidden},
		{name: "public", viewerUID: 8, visibility: types.BotSkillsPublic, wantStatus: http.StatusOK},
		{name: "owner only friend still sees safe metadata", viewerUID: 8, visibility: types.BotSkillsOwner, friend: true, wantStatus: http.StatusOK},
		{name: "owner only stranger", viewerUID: 8, visibility: types.BotSkillsOwner, wantStatus: http.StatusForbidden},
		{name: "missing legacy value stranger", viewerUID: 8, visibility: "", wantStatus: http.StatusForbidden},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			handler, db := newBotSkillDefinitionTestHandler()
			db.configs[43].SkillsVisibility = tc.visibility
			db.records[43].Definition.Skills = []types.BotSkillRef{{
				Source: "skillhub", SkillID: "catsco/example", Version: "1.0.0", ContentHash: testSkillHash,
			}}
			if tc.friend {
				db.friends[[2]int64{tc.viewerUID, 43}] = true
			}
			req := httptest.NewRequest(http.MethodGet, "/api/agents/skills?uid=43", nil)
			req = req.WithContext(context.WithValue(req.Context(), uidKey, tc.viewerUID))
			rec := httptest.NewRecorder()

			handler.HandleViewerSkills(rec, req)

			if rec.Code != tc.wantStatus {
				t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
			}
			if tc.wantStatus == http.StatusOK {
				body := rec.Body.String()
				if !strings.Contains(body, `"skillId":"catsco/example"`) || strings.Contains(body, "contentHash") || strings.Contains(body, "revision") {
					t.Fatalf("viewer response was not redacted: %s", body)
				}
			} else if !strings.Contains(rec.Body.String(), "Agent 所有者未公开技能列表") {
				t.Fatalf("missing private-state message: %s", rec.Body.String())
			}
		})
	}
}

func TestBotDefinitionSkillsResolvePrivateDisplayNamesWithoutExposingPackageData(t *testing.T) {
	handler, db := newBotSkillDefinitionTestHandler()
	db.records[43].Definition.Skills = []types.BotSkillRef{{
		Source: "skillhub", SkillID: "priv_owned", Version: "v_1", ContentHash: testSkillHash,
	}}
	handler.SetSkillMetadataResolver(func(_ context.Context, botUID int64, skills []types.BotSkillRef) (map[string]BotSkillDisplayMetadata, error) {
		if botUID != 43 || len(skills) != 1 || skills[0].SkillID != "priv_owned" {
			t.Fatalf("unexpected metadata scope bot=%d skills=%+v", botUID, skills)
		}
		return map[string]BotSkillDisplayMetadata{botSkillMetadataKey("priv_owned", "v_1"): {
			DisplayName: "cloud-html-artifact", ViewerSummary: "把网页发布为可分享的应用。", RevisionNumber: 3, LastChangedBy: "lin",
			LastChangedAt: "2026-08-22T02:03:04Z", ChangeSource: "conversation_mutation",
		}}, nil
	})

	owner := httptest.NewRequest(http.MethodGet, "/api/bots/definition/skills?uid=43", nil)
	owner = owner.WithContext(context.WithValue(owner.Context(), uidKey, int64(7)))
	ownerRec := httptest.NewRecorder()
	handler.HandleOwnerSkills(ownerRec, owner)
	if ownerRec.Code != http.StatusOK || !strings.Contains(ownerRec.Body.String(), `"displayName":"cloud-html-artifact"`) {
		t.Fatalf("owner status=%d body=%s", ownerRec.Code, ownerRec.Body.String())
	}

	if !strings.Contains(ownerRec.Body.String(), `"description":"把网页发布为可分享的应用。"`) {
		t.Fatal("owner did not receive the display summary")
	}
	db.friends[[2]int64{8, 43}] = true
	viewer := httptest.NewRequest(http.MethodGet, "/api/agents/skills?uid=43", nil)
	viewer = viewer.WithContext(context.WithValue(viewer.Context(), uidKey, int64(8)))
	viewerRec := httptest.NewRecorder()
	handler.HandleViewerSkills(viewerRec, viewer)
	if viewerRec.Code != http.StatusOK || !strings.Contains(viewerRec.Body.String(), `"displayName":"cloud-html-artifact"`) {
		t.Fatalf("viewer status=%d body=%s", viewerRec.Code, viewerRec.Body.String())
	}
	for _, field := range []string{`"description":"把网页发布为可分享的应用。"`, `"revisionNumber":3`, `"lastChangedBy":"lin"`, `"lastChangedAt":"2026-08-22T02:03:04Z"`, `"changeSource":"conversation_mutation"`} {
		if !strings.Contains(viewerRec.Body.String(), field) {
			t.Fatalf("viewer response missing safe metadata %s: %s", field, viewerRec.Body.String())
		}
	}
	if strings.Contains(viewerRec.Body.String(), "contentHash") || strings.Contains(viewerRec.Body.String(), testSkillHash) {
		t.Fatalf("viewer response leaked package identity: %s", viewerRec.Body.String())
	}
	if strings.Contains(viewerRec.Body.String(), "lastChangedByUserUid") {
		t.Fatalf("viewer response leaked the raw actor uid: %s", viewerRec.Body.String())
	}

	handler.SetSkillMetadataResolver(func(context.Context, int64, []types.BotSkillRef) (map[string]BotSkillDisplayMetadata, error) {
		return nil, errors.New("temporary upstream outage")
	})
	fallbackRec := httptest.NewRecorder()
	handler.HandleOwnerSkills(fallbackRec, owner)
	if fallbackRec.Code != http.StatusOK || strings.Contains(fallbackRec.Body.String(), "displayName") {
		t.Fatalf("metadata outage should degrade gracefully: status=%d body=%s", fallbackRec.Code, fallbackRec.Body.String())
	}

	runtimeMetadataCalls := 0
	handler.SetSkillMetadataResolver(func(context.Context, int64, []types.BotSkillRef) (map[string]BotSkillDisplayMetadata, error) {
		runtimeMetadataCalls++
		return nil, nil
	})
	runtime := httptest.NewRequest(http.MethodGet, "/api/bot/definition/skills", nil)
	runtime = runtime.WithContext(context.WithValue(runtime.Context(), uidKey, int64(43)))
	runtimeRec := httptest.NewRecorder()
	handler.HandleRuntimeSkills(runtimeRec, runtime)
	if runtimeRec.Code != http.StatusOK || runtimeMetadataCalls != 0 {
		t.Fatalf("runtime sync must not depend on display metadata: status=%d calls=%d", runtimeRec.Code, runtimeMetadataCalls)
	}
}

func TestBotDefinitionViewerSkillHistoryIsReadOnlyScopedAndMarksCurrent(t *testing.T) {
	handler, db := newBotSkillDefinitionTestHandler()
	db.records[43].Definition.Skills = []types.BotSkillRef{
		{Source: "skillhub", SkillID: "priv_owned", Version: "v_2", ContentHash: testSkillHash},
		{Source: "skillhub", SkillID: "catsco/public", Version: "1.0.0", ContentHash: testSkillHash},
	}
	db.friends[[2]int64{8, 43}] = true
	handler.SetSkillHistoryResolver(func(_ context.Context, botUID int64, skillID string, limit int64, before int64) (BotSkillVersionHistory, error) {
		if botUID != 43 || skillID != "priv_owned" || limit != 1 || before != 3 {
			t.Fatalf("unexpected history scope bot=%d skill=%q limit=%d before=%d", botUID, skillID, limit, before)
		}
		return BotSkillVersionHistory{
			SkillID: skillID,
			Versions: []BotSkillVersionHistoryEntry{{
				Source: "skillhub", SkillID: skillID, Version: "v_2", DisplayName: "review-helper",
				RevisionNumber: 2, LastChangedAt: "2026-08-23T02:03:04Z", ChangeSource: "conversation_mutation",
			}},
			NextBeforeRevisionNumber: 2,
		}, nil
	})

	req := httptest.NewRequest(http.MethodGet, "/api/agents/skill-versions?uid=43&skill_id=priv_owned&limit=1&before_revision=3", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(8)))
	rec := httptest.NewRecorder()
	handler.HandleViewerSkillHistory(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	body := rec.Body.String()
	for _, expected := range []string{
		`"botId":"43"`, `"skillId":"priv_owned"`, `"currentVersion":"v_2"`,
		`"revisionNumber":2`, `"lastChangedBy":"修改者未记录"`, `"current":true`,
		`"nextBeforeRevisionNumber":2`,
	} {
		if !strings.Contains(body, expected) {
			t.Fatalf("history response missing %s: %s", expected, body)
		}
	}
	for _, forbidden := range []string{"contentHash", testSkillHash, "packagePath", "actorUserUid"} {
		if strings.Contains(body, forbidden) {
			t.Fatalf("history response leaked %q: %s", forbidden, body)
		}
	}

	missing := httptest.NewRequest(http.MethodGet, "/api/agents/skill-versions?uid=43&skill_id=priv_missing", nil)
	missing = missing.WithContext(context.WithValue(missing.Context(), uidKey, int64(8)))
	missingRec := httptest.NewRecorder()
	handler.HandleViewerSkillHistory(missingRec, missing)
	if missingRec.Code != http.StatusNotFound {
		t.Fatalf("missing status=%d body=%s", missingRec.Code, missingRec.Body.String())
	}

	public := httptest.NewRequest(http.MethodGet, "/api/agents/skill-versions?uid=43&skill_id=catsco%2Fpublic", nil)
	public = public.WithContext(context.WithValue(public.Context(), uidKey, int64(8)))
	publicRec := httptest.NewRecorder()
	handler.HandleViewerSkillHistory(publicRec, public)
	if publicRec.Code != http.StatusBadRequest {
		t.Fatalf("public status=%d body=%s", publicRec.Code, publicRec.Body.String())
	}

	stranger := httptest.NewRequest(http.MethodGet, "/api/agents/skill-versions?uid=43&skill_id=priv_owned", nil)
	stranger = stranger.WithContext(context.WithValue(stranger.Context(), uidKey, int64(9)))
	strangerRec := httptest.NewRecorder()
	handler.HandleViewerSkillHistory(strangerRec, stranger)
	if strangerRec.Code != http.StatusForbidden {
		t.Fatalf("stranger status=%d body=%s", strangerRec.Code, strangerRec.Body.String())
	}
}

func TestBotDefinitionSkillsUseUnifiedRevisionAndCanonicalOrder(t *testing.T) {
	handler, db := newBotSkillDefinitionTestHandler()
	req := httptest.NewRequest(http.MethodPatch, "/api/bot/definition/skills", strings.NewReader(
		`{"revision":2,"skills":[`+
			`{"source":"skillhub","skillId":" z-skill ","version":" private-2 ","contentHash":"`+testSkillHash+`"},`+
			`{"source":"SKILLHUB","skillId":"a-skill","version":"1.0.0","contentHash":"`+testSkillHash+`"}]}`,
	))
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(43)))
	rec := httptest.NewRecorder()
	handler.HandleRuntimeSkills(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"revision":3`) {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	want := []types.BotSkillRef{
		{Source: "skillhub", SkillID: "a-skill", Version: "1.0.0", ContentHash: testSkillHash},
		{Source: "skillhub", SkillID: "z-skill", Version: "private-2", ContentHash: testSkillHash},
	}
	if !reflect.DeepEqual(db.records[43].Definition.Skills, want) {
		t.Fatalf("skills=%+v want=%+v", db.records[43].Definition.Skills, want)
	}
	if db.records[43].Definition.Model.ModelID != "minimax-m3" ||
		db.records[43].Definition.Prompt == nil {
		t.Fatalf("non-skill fields changed: %+v", db.records[43].Definition)
	}
}

func TestBotDefinitionSkillsRejectStaleRevisionAndInvalidRefs(t *testing.T) {
	handler, _ := newBotSkillDefinitionTestHandler()
	cases := []struct {
		name   string
		body   string
		status int
	}{
		{name: "missing revision", body: `{"skills":[]}`, status: http.StatusBadRequest},
		{name: "stale revision", body: `{"revision":1,"skills":[]}`, status: http.StatusConflict},
		{name: "missing skills", body: `{"revision":2}`, status: http.StatusBadRequest},
		{name: "unknown field", body: `{"revision":2,"skills":[],"model":{}}`, status: http.StatusBadRequest},
		{name: "unsafe id", body: `{"revision":2,"skills":[{"source":"skillhub","skillId":"../a","version":"1","contentHash":"` + testSkillHash + `"}]}`, status: http.StatusBadRequest},
		{name: "bad hash", body: `{"revision":2,"skills":[{"source":"skillhub","skillId":"a","version":"1","contentHash":"sha256:` + testSkillHash + `"}]}`, status: http.StatusBadRequest},
		{name: "duplicate id", body: `{"revision":2,"skills":[{"source":"skillhub","skillId":"a","version":"1","contentHash":"` + testSkillHash + `"},{"source":"skillhub","skillId":"a","version":"2","contentHash":"` + testSkillHash + `"}]}`, status: http.StatusBadRequest},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPatch, "/api/bot/definition/skills", strings.NewReader(tc.body))
			req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(43)))
			rec := httptest.NewRecorder()
			handler.HandleRuntimeSkills(rec, req)
			if rec.Code != tc.status {
				t.Fatalf("status=%d body=%s want=%d", rec.Code, rec.Body.String(), tc.status)
			}
		})
	}
}

func TestBotDefinitionSkillsAcceptFullOwnerWorkspace(t *testing.T) {
	// Pin the shared value: the XiaoBa runtime and the SkillHub metadata service
	// enforce the same number, and a silent rollback here is exactly how the
	// friends view lost every Skill but the one installed from SkillHub.
	if maxBotSkillRefs != 1024 {
		t.Fatalf("maxBotSkillRefs=%d want 1024 to match XiaoBa-CLI and SkillHub", maxBotSkillRefs)
	}
	// Every case saves once, so each one needs its own store: a second save
	// would fail on the revision the first one advanced.
	patch := func(count int) *httptest.ResponseRecorder {
		handler, _ := newBotSkillDefinitionTestHandler()
		refs := make([]types.BotSkillRef, 0, count)
		for index := 0; index < count; index++ {
			refs = append(refs, types.BotSkillRef{
				Source:      "skillhub",
				SkillID:     fmt.Sprintf("priv_%064x", index),
				Version:     fmt.Sprintf("v_%s", testSkillHash[:32]),
				ContentHash: testSkillHash,
			})
		}
		payload, err := json.Marshal(map[string]any{"revision": 2, "skills": refs})
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(http.MethodPatch, "/api/bot/definition/skills", bytes.NewReader(payload))
		req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(43)))
		rec := httptest.NewRecorder()
		handler.HandleRuntimeSkills(rec, req)
		return rec
	}
	// 374 is a real operator workspace, which the previous 256 rejected.
	for _, testCase := range []struct {
		name   string
		count  int
		status int
	}{
		{name: "real workspace", count: 374, status: http.StatusOK},
		{name: "full workspace", count: 1024, status: http.StatusOK},
		{name: "over cap", count: 1025, status: http.StatusBadRequest},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			if rec := patch(testCase.count); rec.Code != testCase.status {
				t.Fatalf("status=%d body=%s want=%d", rec.Code, rec.Body.String(), testCase.status)
			}
		})
	}
}

func TestBotDefinitionSkillsOwnerAndRuntimeScope(t *testing.T) {
	handler, db := newBotSkillDefinitionTestHandler()
	friend := httptest.NewRequest(http.MethodGet, "/api/bots/definition/skills?uid=43", nil)
	friend = friend.WithContext(context.WithValue(friend.Context(), uidKey, int64(8)))
	friendRec := httptest.NewRecorder()
	handler.HandleOwnerSkills(friendRec, friend)
	if friendRec.Code != http.StatusForbidden {
		t.Fatalf("friend status=%d body=%s", friendRec.Code, friendRec.Body.String())
	}

	runtime := httptest.NewRequest(http.MethodPatch, "/api/bot/definition/skills?uid=99", strings.NewReader(
		`{"revision":2,"skills":[]}`,
	))
	runtime = runtime.WithContext(context.WithValue(runtime.Context(), uidKey, int64(43)))
	runtimeRec := httptest.NewRecorder()
	handler.HandleRuntimeSkills(runtimeRec, runtime)
	if runtimeRec.Code != http.StatusOK {
		t.Fatalf("runtime status=%d body=%s", runtimeRec.Code, runtimeRec.Body.String())
	}
	if db.records[99] != nil || db.records[43].Runtime.DesiredRevision != 2 {
		t.Fatalf("runtime query uid escaped scope: records=%+v", db.records)
	}
}

func TestFullBotDefinitionResponseIncludesSkills(t *testing.T) {
	handler, db := newBotSkillDefinitionTestHandler()
	db.records[43].Definition.Skills = []types.BotSkillRef{{
		Source: "skillhub", SkillID: "a", Version: "1", ContentHash: testSkillHash,
	}}
	req := httptest.NewRequest(http.MethodGet, "/api/bot/definition", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(43)))
	rec := httptest.NewRecorder()
	handler.HandleRuntimeDefinition(rec, req)
	if rec.Code != http.StatusOK ||
		!strings.Contains(rec.Body.String(), `"skills":[{"source":"skillhub"`) {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
}

func TestBotDefinitionSkillsNoopKeepsUnifiedRevision(t *testing.T) {
	handler, db := newBotSkillDefinitionTestHandler()
	db.records[43].Definition.Skills = []types.BotSkillRef{{
		Source: "skillhub", SkillID: "a", Version: "1", ContentHash: testSkillHash,
	}}
	req := httptest.NewRequest(http.MethodPatch, "/api/bot/definition/skills", strings.NewReader(
		`{"revision":2,"skills":[{"source":"skillhub","skillId":"a","version":"1","contentHash":"`+
			testSkillHash+`"}]}`,
	))
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(43)))
	rec := httptest.NewRecorder()
	handler.HandleRuntimeSkills(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"revision":2`) {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
}
