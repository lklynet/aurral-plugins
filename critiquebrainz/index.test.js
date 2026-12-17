import assert from "node:assert/strict";
import test from "node:test";
import { fetchReviews, testCritiqueBrainz } from "./index.js";

const RG_ID = "aaaaaaaa-2222-3333-4444-555555555555";
const REVIEW_ID = "11111111-2222-3333-4444-555555555555";

test("fetchReviews formats CritiqueBrainz reviews and appends a write link", async () => {
  const requested = [];
  const answer = await fetchReviews(
    {
      entityId: RG_ID,
      entityType: "release_group",
      label: "OK Computer",
      settings: { language: "en" },
    },
    async (url) => {
      requested.push(url);
      return new Response(
        JSON.stringify({
          count: 2,
          reviews: [
            { id: RG_ID, rating: null, text: "Unrated", user: { display_name: "bob" } },
            {
              id: REVIEW_ID,
              rating: 5,
              text: "## Masterpiece\nAn unforgettable album.",
              created: "2025-04-01T12:00:00Z",
              user: { display_name: "alice" },
            },
          ],
        }),
        { status: 200 },
      );
    },
  );
  assert.match(requested[0], /entity_type=release_group/);
  assert.match(requested[0], /language=en/);
  assert.equal(answer.message, '2 CritiqueBrainz reviews for "OK Computer"');
  assert.equal(answer.links.length, 3);
  assert.equal(answer.links[0].subtitle, "bob");
  assert.equal(answer.links[1].title, "Masterpiece An unforgettable album.");
  assert.equal(answer.links[1].subtitle, "5/5 · alice");
  assert.equal(answer.links[1].url, `https://critiquebrainz.org/review/${REVIEW_ID}`);
  assert.equal(answer.links[2].url, `https://critiquebrainz.org/review/write/release_group/${RG_ID}/`);
});

test("fetchReviews invites writing the first review when none exist", async () => {
  const answer = await fetchReviews(
    {
      entityId: RG_ID,
      entityType: "artist",
      label: "Obscure Band",
      settings: {},
    },
    async () => new Response(JSON.stringify({ count: 0, reviews: [] }), { status: 200 }),
  );
  assert.equal(answer.message, 'No CritiqueBrainz reviews yet for "Obscure Band".');
  assert.equal(answer.links.length, 1);
  assert.match(answer.links[0].title, /Be the first to review/);
});

test("testCritiqueBrainz reports API connectivity", async () => {
  const ok = await testCritiqueBrainz(
    {},
    async () => new Response(JSON.stringify({ count: 15200, reviews: [] }), { status: 200 }),
  );
  assert.match(ok.message, /Connected to CritiqueBrainz/);
});
