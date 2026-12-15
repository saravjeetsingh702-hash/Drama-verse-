const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const ALICE_UID = "alice_uid_01";
const BOB_UID = "bob_uid_02";
const ADMIN_UID = "admin_owner_01";
const ADMIN_EMAIL = "saravjeetsingh702@gmail.com";

const [emulatorHost, emulatorPortStr] = (
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085"
).split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

function pastDate(msAgo = 5000) {
  return new Date(Date.now() - msAgo);
}

function validDramaPayload(createdBy = ADMIN_UID, overrides = {}) {
  const ts = pastDate(10000);
  return {
    title: "Crown of Crimson Rain",
    nativeTitle: "붉은 비의 왕관",
    category: "KOREAN",
    genres: ["Historical", "Romance"],
    releaseYear: 2026,
    totalSeasons: 2,
    rating: 9.4,
    synopsis: "A hidden royal heir and a palace chronicler uncover a forbidden conspiracy under autumn rain.",
    cast: "Lee Seo-jun, Kim Ha-neul",
    posterKey: "preset:kdrama_crown",
    bannerKey: "preset:seoul_noir",
    featured: true,
    premiumOnly: false,
    rightsHolder: "DramaVerse Originals (CC-BY Licensed Sample)",
    rightsVerified: true,
    published: true,
    createdBy,
    createdAt: ts,
    updatedAt: ts,
    ...overrides,
  };
}

function validEpisodePayload(dramaId = "kdrama_crown", createdBy = ADMIN_UID, overrides = {}) {
  const ts = pastDate(8000);
  return {
    dramaId,
    seasonNumber: 1,
    episodeNumber: 1,
    title: "The Lantern Oath",
    synopsis: "An unexpected encounter in the palace garden sparks a dangerous alliance.",
    durationMinutes: 52,
    videoUrl: "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/Sintel.mp4",
    thumbnailKey: "preset:kdrama_crown",
    premiumOnly: false,
    rightsHolder: "Blender Foundation / CC-BY 3.0 Sample",
    rightsVerified: true,
    published: true,
    createdBy,
    createdAt: ts,
    updatedAt: ts,
    ...overrides,
  };
}

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

test("Unauthenticated users cannot read or write any collection", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  await assertFails(
    unauthDb.collection("dramas").where("published", "==", true).where("rightsVerified", "==", true).get()
  );
  await assertFails(unauthDb.collection("users").doc(ALICE_UID).get());
  await assertFails(unauthDb.collection("catalog_meta").doc("state").get());
  await assertFails(
    unauthDb.collection("users").doc(ALICE_UID).set({
      userId: ALICE_UID,
      displayName: "Unauth",
      membershipTier: "FREE",
      createdAt: pastDate(),
      updatedAt: pastDate(),
    })
  );
});

test("User profile: owner can register FREE profile, edit displayName & membership, cannot spoof others or escalate role", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const ts = pastDate(10000);

  // Cannot self-assign PREMIUM on registration
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).set({
      userId: ALICE_UID,
      displayName: "Alice",
      membershipTier: "PREMIUM",
      createdAt: ts,
      updatedAt: ts,
    })
  );

  // Cannot inject ghost admin/role field
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).set({
      userId: ALICE_UID,
      displayName: "Alice",
      membershipTier: "FREE",
      isAdmin: true,
      createdAt: ts,
      updatedAt: ts,
    })
  );

  // Valid FREE profile creation succeeds
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).set({
      userId: ALICE_UID,
      displayName: "Alice Kim",
      membershipTier: "FREE",
      preferredSubtitleLang: "en",
      createdAt: ts,
      updatedAt: ts,
    })
  );

  // Owner updates displayName, membershipTier, and subtitle preference
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).update({
      displayName: "Alice K.",
      membershipTier: "PREMIUM",
      preferredSubtitleLang: "ko",
      updatedAt: pastDate(1000),
    })
  );

  // Tampered future timestamp rejected
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({
      membershipTier: "FREE",
      updatedAt: new Date(Date.now() + 60000),
    })
  );

  // Immutable createdAt mutation rejected
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({
      createdAt: pastDate(500),
      updatedAt: pastDate(500),
    })
  );

  // Bob cannot read, list, or modify Alice's profile
  await assertFails(bobDb.collection("users").get());
  await assertFails(bobDb.collection("users").doc(ALICE_UID).get());
  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).update({ displayName: "Hacked", updatedAt: pastDate(500) })
  );
});

test("User library subcollection: Watchlist, Favourites, and Season/Episode progress isolated per user", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const ts = pastDate(10000);

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("library").doc("kdrama_crown").set({
      dramaId: "kdrama_crown",
      inWatchlist: true,
      favorite: false,
      lastSeasonNumber: 1,
      lastEpisodeNumber: 1,
      lastPositionMs: 0,
      createdAt: ts,
      updatedAt: ts,
    })
  );

  // Owner list query on subcollection succeeds
  await assertSucceeds(aliceDb.collection("users").doc(ALICE_UID).collection("library").get());

  // Partial update toggling favourite & saving season 2 episode 3 resume position succeeds
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("library").doc("kdrama_crown").update({
      favorite: true,
      lastSeasonNumber: 2,
      lastEpisodeNumber: 3,
      lastPositionMs: 92500,
      updatedAt: pastDate(1000),
    })
  );

  // Invalid season number out of bounds rejected
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).collection("library").doc("kdrama_crown").update({
      lastSeasonNumber: 99,
      updatedAt: pastDate(500),
    })
  );

  // Cross-user read/list/write/delete fails
  await assertFails(bobDb.collection("users").doc(ALICE_UID).collection("library").get());
  await assertFails(bobDb.collection("users").doc(ALICE_UID).collection("library").doc("kdrama_crown").get());
  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).collection("library").doc("kdrama_crown").update({
      favorite: false,
      updatedAt: pastDate(500),
    })
  );
  await assertFails(bobDb.collection("users").doc(ALICE_UID).collection("library").doc("kdrama_crown").delete());
});

test("Admin Studio: owner admin manages dramas, seasons, episodes & catalog_meta; spoofed/normal users blocked", async () => {
  const adminDb = testEnv.authenticatedContext(ADMIN_UID, {
    email: ADMIN_EMAIL,
    email_verified: true,
  }).firestore();
  const spoofedAdminDb = testEnv.authenticatedContext("spoof_uid", {
    email: ADMIN_EMAIL,
    email_verified: false,
  }).firestore();
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();

  // Normal user cannot write dramas or catalog_meta or admins
  await assertFails(aliceDb.collection("dramas").doc("kdrama_crown").set(validDramaPayload(ALICE_UID)));
  await assertFails(
    aliceDb.collection("catalog_meta").doc("state").set({
      seeded: true,
      updatedBy: ALICE_UID,
      updatedAt: pastDate(1000),
    })
  );
  await assertFails(aliceDb.collection("admins").doc(ALICE_UID).set({ grantedAt: pastDate(1000) }));

  // Unverified email spoofing admin fails
  await assertFails(spoofedAdminDb.collection("dramas").doc("kdrama_crown").set(validDramaPayload("spoof_uid")));

  // Admin cannot publish drama without rightsVerified = true
  await assertFails(
    adminDb.collection("dramas").doc("unverified_drama").set(
      validDramaPayload(ADMIN_UID, { rightsVerified: false, published: true })
    )
  );

  // Admin creates multi-season rights-verified published drama
  await assertSucceeds(adminDb.collection("dramas").doc("kdrama_crown").set(validDramaPayload(ADMIN_UID)));

  // Admin marks catalog_meta as seeded
  await assertSucceeds(
    adminDb.collection("catalog_meta").doc("state").set({
      seeded: true,
      updatedBy: ADMIN_UID,
      updatedAt: pastDate(1000),
    })
  );
  // Signed-in viewer can read catalog_meta state doc, cannot list
  await assertSucceeds(aliceDb.collection("catalog_meta").doc("state").get());
  await assertFails(aliceDb.collection("catalog_meta").get());

  // Admin creates Season 1 & Season 2 episodes under existing parent drama
  await assertSucceeds(
    adminDb.collection("dramas").doc("kdrama_crown").collection("episodes").doc("s1_ep_1").set(
      validEpisodePayload("kdrama_crown", ADMIN_UID, { seasonNumber: 1, episodeNumber: 1 })
    )
  );
  await assertSucceeds(
    adminDb.collection("dramas").doc("kdrama_crown").collection("episodes").doc("s2_ep_1").set(
      validEpisodePayload("kdrama_crown", ADMIN_UID, { seasonNumber: 2, episodeNumber: 1, title: "Return of the Crimson Moon" })
    )
  );

  // Orphaned episode under missing parent drama rejected
  await assertFails(
    adminDb.collection("dramas").doc("missing_drama").collection("episodes").doc("ep_1").set(
      validEpisodePayload("missing_drama", ADMIN_UID)
    )
  );

  // Non-HTTPS videoUrl rejected
  await assertFails(
    adminDb.collection("dramas").doc("kdrama_crown").collection("episodes").doc("ep_bad").set(
      validEpisodePayload("kdrama_crown", ADMIN_UID, { videoUrl: "http://insecure.example.com/v.mp4" })
    )
  );

  // Viewer filtered queries succeed; unfiltered list queries fail
  await assertSucceeds(
    aliceDb.collection("dramas").where("published", "==", true).where("rightsVerified", "==", true).get()
  );
  await assertSucceeds(
    aliceDb.collection("dramas").doc("kdrama_crown").collection("episodes")
      .where("published", "==", true)
      .where("rightsVerified", "==", true)
      .get()
  );
  await assertFails(aliceDb.collection("dramas").get());
  await assertFails(aliceDb.collection("dramas").doc("kdrama_crown").collection("episodes").get());

  // Viewer cannot edit or delete dramas or episodes
  await assertFails(
    aliceDb.collection("dramas").doc("kdrama_crown").update({ totalSeasons: 5, updatedAt: pastDate(500) })
  );
  await assertFails(aliceDb.collection("dramas").doc("kdrama_crown").delete());
  await assertFails(
    aliceDb.collection("dramas").doc("kdrama_crown").collection("episodes").doc("s1_ep_1").delete()
  );

  // Admin can update drama seasons & episode details, and delete both cleanly
  await assertSucceeds(
    adminDb.collection("dramas").doc("kdrama_crown").update({
      title: "Crown of Crimson Rain: Director Cut",
      totalSeasons: 3,
      updatedAt: pastDate(500),
    })
  );
  await assertSucceeds(
    adminDb.collection("dramas").doc("kdrama_crown").collection("episodes").doc("s2_ep_1").update({
      seasonNumber: 2,
      episodeNumber: 2,
      updatedAt: pastDate(500),
    })
  );
  await assertSucceeds(
    adminDb.collection("dramas").doc("kdrama_crown").collection("episodes").doc("s1_ep_1").delete()
  );
  await assertSucceeds(
    adminDb.collection("dramas").doc("kdrama_crown").collection("episodes").doc("s2_ep_1").delete()
  );
  await assertSucceeds(adminDb.collection("dramas").doc("kdrama_crown").delete());
});
