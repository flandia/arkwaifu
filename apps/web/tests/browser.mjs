import assert from "node:assert/strict";
import { resolve, sep } from "node:path";
import { chromium } from "playwright-core";

const origin = "https://archive.invalid";
const dist = resolve("dist");
const categories = ["illustration", "background", "item", "character", "audio", "video"];
const special = "MiXeD/光?#$&%+[.*]";
const artwork = (category, id) => ({
  namespace: "narrative",
  category,
  id,
  size: 100,
  url: origin + "/favicon.png",
  ...(category === "audio" || category === "video"
    ? { format: category, mime: category === "audio" ? "audio/ogg" : "video/webm" }
    : {
        format: "image",
        mime: "image/png",
        width: 20,
        height: 10,
        previewUrl: origin + "/favicon.png",
      }),
});
const data = [
  ...categories.map((category) => artwork(category, "shared-" + category)),
  artwork("illustration", special),
  artwork("audio", special),
  ...Array.from({ length: 8000 }, (_, i) => artwork("item", "crowd-" + i)),
  ...Array.from({ length: 36 }, (_, i) => artwork("video", "clip-" + i)),
];
const section = {
  movementID: "arc / 1",
  id: "s1",
  name: "Daybreak",
  type: "main_theme",
  keyVisualUrl: origin + "/favicon.png",
};
const movements = [
  { id: "mainline", name: "为了明日", sections: ["黑暗时代·上", "黑暗时代·下"] },
  { id: "ssline_1", name: "方舟", sections: ["巴别塔", "生于黑夜"] },
  { id: "ssline_13", name: "燎原", sections: ["人们，我们", "时间啊，向前！"] },
].map(({ id, name, sections }) => ({
  id,
  name,
  sectionCount: sections.length,
  items: sections.map((title, index) => ({
    kind: "section",
    section: {
      id: id + "_" + index,
      type: id === "mainline" ? "main_theme" : "side_story",
      name: title,
      storyCount: 7,
      description: "",
      openingMedia: [],
    },
  })),
}));
const groups = [
  ["events", "act17d0", "源石尘行动"],
  ["events", "act36side", "泰拉饭"],
  ["others", "others:activities:a:ref", "activities/a/ref"],
  ["others", "others:activities:b:training", "activities/b/training"],
  ["others", "others:obt:guide:train", "obt/guide/train"],
].map(([archiveCategory, id, name]) => ({
  archiveCategory,
  id,
  name,
  type: archiveCategory === "events" ? "side_story" : "others",
  previewAssetReferences: [],
}));
const stories = Array.from({ length: 7 }, (_, index) => ({
  name: index === 0 ? "射击训练" : "Record " + index,
  id: "part_" + index,
  code: "A-" + index,
  previewAssetReferences: [],
}));
const gallery = {
  id: "sun / rise",
  name: "Sunrise",
  description: "",
  parent: {
    kind: "score",
    movementID: section.movementID,
    movementName: "Arc",
    sectionID: section.id,
    sectionName: section.name,
  },
  previewUrls: [origin + "/favicon.png", origin + "/missing-art.png"],
};
const member = (id) => ({
  cgID: id,
  asset: { category: "illustration", id },
  previewUrl: origin + "/favicon.png",
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    reducedMotion: "reduce",
    serviceWorkers: "block",
  });
  page.setDefaultTimeout(7000);
  const errors = [];
  const external = [];
  let loads = 0;
  const originals = new Set();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem("arkwaifu-ui-language", "en"));
  await page.route("**/*", async (route) => {
    const { origin: host, pathname } = new URL(route.request().url());
    if (pathname.startsWith("/api/")) {
      let json = [];
      const [, , , area, owner, item] = pathname.split("/");
      if (area === "scores") {
        const movement = movements.find((m) => m.id === owner);
        json = !owner
          ? movements.map(({ id, name, sectionCount }) => ({ id, name, sectionCount }))
          : !item
            ? movement
            : { ...movement.items[0].section, stories, media: [], imageReferences: [] };
      } else if (area === "archives") {
        const records = groups.filter((group) => group.archiveCategory === owner);
        json = !owner
          ? ["events", "others"].map((archiveCategory) => ({
              archiveCategory,
              groupCount: groups.filter((group) => group.archiveCategory === archiveCategory)
                .length,
            }))
          : !item
            ? records
            : { ...records[0], stories, media: [], imageReferences: [], openingMedia: [] };
      } else if (pathname.endsWith("/orphans")) {
        loads++;
        json = pathname.startsWith("/api/CN/") ? [] : data;
      } else if (pathname.endsWith("/assets/presentation")) {
        json = Array.from({ length: 37 }, (_, i) => ({
          namespace: "presentation",
          category: "background",
          format: "image",
          mime: "image/png",
          id: "screen-" + i,
          previewUrl: origin + "/favicon.png?screen=" + i,
          width: 1280,
          height: 720,
          size: 800000,
          referenceCount: 1,
          duration: null,
        }));
      } else if (pathname.endsWith("/reverse-references")) {
        json = {
          names: [],
          characterVariants: [],
          textures: [],
          occurrences: [],
          galleries: [],
          collections: [],
        };
      } else if (pathname.startsWith("/api/assets/material/character/")) {
        json = {
          ...artwork("character", "avg_003_kalts_1:body:1"),
          characterID: "long".repeat(40),
          materialType: "character",
          reverseReferences: [],
        };
      } else if (pathname.startsWith("/api/assets/narrative/audio/")) {
        json = artwork("audio", "shared-audio");
      } else if (pathname === "/api/EN/galleries/volume") {
        json = {
          ...gallery,
          id: "volume",
          groups: [{ id: "set", name: "First", references: [member("day"), member("night")] }],
        };
      } else if (/^\/api\/assets\/narrative\/(illustration|item)\//.test(pathname)) {
        json = {
          ...artwork(pathname.split("/").at(-2), decodeURIComponent(pathname.split("/").at(-1))),
          materials: [],
        };
      } else if (pathname.endsWith("/home-update")) {
        json = {
          latestSections: pathname.startsWith("/api/CN/")
            ? [{ ...section, keyVisualUrl: null }]
            : [section],
          databaseUpdatedAt: "Fri, 11 Dec 2026 06:45:37 GMT",
        };
      } else if (pathname.endsWith("/galleries") && pathname.startsWith("/api/EN/")) {
        json = [gallery, { ...gallery, id: "night", name: "Night", previewUrls: [] }];
      }
      return route.fulfill({ json, headers: { "Access-Control-Allow-Origin": "*" } });
    }
    if (pathname === "/missing-art.png") return route.fulfill({ status: 404, body: "" });
    if (host !== origin) {
      external.push(host);
      return route.abort();
    }
    const screen = new URL(route.request().url()).searchParams.get("screen");
    if (screen) originals.add(screen);
    const file =
      pathname.startsWith("/assets/") || pathname.endsWith(".png")
        ? resolve(dist, "." + pathname)
        : resolve(dist, "index.html");
    assert.ok(file.startsWith(dist + sep));
    return route.fulfill({ path: file });
  });
  const params = () => new URL(page.url()).searchParams;
  await page.goto(origin + "/EN/orphans?category=constructor&keep=1&keep=2&p-item=8");
  const query = page.locator("main input[name=q]");
  const category = page.locator("main select[name=category]");
  const links = page.locator('main a[href*="/assets/narrative/"]');
  assert.equal(await category.inputValue(), "");
  assert.deepEqual(
    new Set(await category.locator("option").evaluateAll((options) => options.map((o) => o.value))),
    new Set(["", ...categories]),
  );
  assert.ok(await query.evaluate((input) => input.labels.length > 0));
  const length = await page.evaluate(() => history.length);
  const expandItems = page.locator('#item button[aria-controls="assets-item"]');
  assert.equal(await page.locator('main button[aria-expanded="false"]').count(), categories.length);
  assert.equal(
    await page.locator("main article, main audio, main video, main input[type=number]").count(),
    0,
  );
  await expandItems.press("Enter");
  await page.locator('main a[href$="/item/crowd-0"]').waitFor();
  assert.equal(await expandItems.getAttribute("aria-expanded"), "true");
  assert.ok((await links.count()) <= 24);
  const scrollToTail = () =>
    links.last().evaluate((link) => link.scrollIntoView({ block: "center" }));
  for (const id of [20, 32, 44, 56]) {
    await scrollToTail();
    await page.locator(`main a[href$="/item/crowd-${id}"]`).waitFor();
  }
  assert.ok((await links.count()) <= 48);
  assert.equal(await page.locator("main audio, main video").count(), 0);
  const deepAsset = page.locator('main a[href$="/item/crowd-50"]');
  await deepAsset.evaluate((link) => link.scrollIntoView({ block: "center" }));
  const deepTop = await deepAsset.evaluate((link) => link.getBoundingClientRect().top);
  await deepAsset.click();
  await page.locator('main a[href*="/orphans"]').waitFor();
  await page.goBack();
  await deepAsset.waitFor();
  assert.ok(
    await deepAsset.evaluate(
      (link, top) => Math.abs(link.getBoundingClientRect().top - top) <= 2,
      deepTop,
    ),
  );
  assert.equal(await expandItems.getAttribute("aria-expanded"), "true");
  await expandItems.click();
  assert.equal(await expandItems.getAttribute("aria-expanded"), "false");
  assert.equal(await links.count(), 0);
  assert.equal(await page.evaluate(() => history.length), length + 1);
  const toggleVideos = page.locator('#video button[aria-controls="assets-video"]');
  const toggleAudio = page.locator('#audio button[aria-controls="assets-audio"]');
  await toggleVideos.press("Space");
  const videos = page.locator("#assets-video video");
  await videos.first().waitFor();
  assert.ok((await videos.count()) < 36);
  assert.equal(await videos.first().getAttribute("preload"), "none");
  for (const id of [4, 7, 10, 13]) {
    await videos.last().evaluate((video) => video.scrollIntoView({ block: "center" }));
    await page.locator(`#assets-video a[href$="/video/clip-${id}"]`).waitFor();
  }
  await toggleAudio.click();
  assert.equal(await toggleVideos.getAttribute("aria-expanded"), "true");
  assert.equal(await toggleAudio.getAttribute("aria-expanded"), "true");
  await toggleVideos.click();
  assert.equal(await videos.count(), 0);
  assert.equal(await page.locator("#assets-audio audio").count(), 2);
  await toggleAudio.click();
  assert.equal(await links.count(), 0);
  await category.selectOption("item");
  await page.locator('main a[href$="/item/crowd-0"]').waitFor();
  assert.equal(await expandItems.getAttribute("aria-expanded"), "true");
  assert.equal(params().has("p-item"), false);
  assert.equal(await page.locator('main input[name^="p-"]').count(), 0);
  await expandItems.click();
  await query.pressSequentially("crowd-7321", { delay: 15 });
  await page.locator('main a[href$="/item/crowd-7321"]').waitFor();
  assert.equal(await query.inputValue(), "crowd-7321");
  assert.ok(await query.evaluate((input) => input === document.activeElement));
  assert.equal(params().get("q"), "crowd-7321");
  assert.equal(params().has("p-item"), false);
  await category.selectOption("illustration");
  await page.getByRole("heading", { name: "No matching assets" }).waitFor();
  await query.fill("  mixed/光?#$&%+[.*]  ");
  const expected = "/EN/assets/narrative/illustration/" + encodeURIComponent(special);
  await page.locator(`main a[href="${expected}"]`).waitFor();
  assert.equal(await links.count(), 1);
  assert.deepEqual(params().getAll("keep"), ["1", "2"]);
  assert.equal(await page.evaluate(() => history.length), length + 1);
  assert.equal(loads, 1);
  const returnURL = page.url();
  await links.click();
  await page.locator('main a[href*="/orphans"]').waitFor();
  assert.equal(new URL(page.url()).pathname, expected);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator("main a[download]").click(),
  ]);
  assert.equal(download.suggestedFilename(), "favicon.png");
  assert.equal(new URL(page.url()).pathname, expected);
  await page.goBack();
  await query.waitFor();
  assert.equal(page.url(), returnURL);
  assert.equal(await query.inputValue(), "  mixed/光?#$&%+[.*]  ");
  assert.equal(await category.inputValue(), "illustration");
  await page.getByRole("button", { name: "Clear filters" }).click();
  assert.equal(params().toString(), "keep=1&keep=2");
  await page.setViewportSize({ width: 320, height: 700 });
  const headings = page.locator("main h2 button > span:first-child");
  assert.equal(await headings.count(), categories.length);
  assert.ok(
    await headings.evaluateAll((els) =>
      els.every(
        (el) =>
          el.getBoundingClientRect().height < parseFloat(getComputedStyle(el).lineHeight) * 1.5,
      ),
    ),
  );
  await category.selectOption("audio");
  const audio = page.locator('main a[href$="/audio/shared-audio"]');
  await audio.waitFor();
  assert.ok(await audio.evaluate((el) => el.getBoundingClientRect().height >= 44));
  const opener = page.getByRole("button", { name: "Open navigation" });
  const menuID = await opener.getAttribute("aria-controls");
  await opener.click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  assert.equal(menuID, await dialog.getAttribute("id"));
  assert.ok(await dialog.evaluate((el) => el.contains(document.activeElement)));
  await page.keyboard.press("Escape");
  assert.ok(
    await page
      .getByRole("button", { name: "Open navigation" })
      .evaluate((button) => button === document.activeElement),
  );
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  for (const [path, selector] of [
    ["material/character/avg_003_kalts_1%3Abody%3A1", "figure img"],
    ["narrative/audio/shared-audio", "audio"],
  ]) {
    await page.goto(origin + "/EN/assets/" + path);
    await page.locator("main " + selector).waitFor();
    assert.ok(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth &&
          [...document.querySelectorAll("main figure,main aside,main code,main audio")].every(
            (el) => el.getBoundingClientRect().right <= innerWidth + 1,
          ),
      ),
      path,
    );
  }
  const group = "/EN/galleries/volume/groups/set/";
  await page.goto(origin + group + "day");
  await page
    .locator('main a[href="' + group + 'night"]')
    .first()
    .click();
  const record = page.locator('main a[href="/EN/assets/narrative/illustration/night"]');
  await record.click();
  const returnToGroup = page.locator('main a[href="' + group + 'night"]');
  await returnToGroup.click();
  await record.waitFor();
  assert.equal(new URL(page.url()).pathname, group + "night");
  await page.setViewportSize({ width: 1698, height: 1230 });
  await page.goto(origin + "/CN/scores?keep=1&keep=2");
  await query.fill("黑暗时代·上");
  await page.locator('main a[href="/CN/scores/mainline/mainline_0"]').waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForFunction(() => {
    const result = document.querySelector("main li h3");
    return (
      result?.textContent === "黑暗时代·上" && result.getBoundingClientRect().bottom <= innerHeight
    );
  });
  await page.setViewportSize({ width: 1698, height: 1230 });
  assert.equal(await page.locator('main a[href$="mainline_1"]').count(), 0);
  await query.fill("lv");
  await page.getByRole("button", { name: "Clear search" }).waitFor();
  assert.ok(
    await page
      .locator("main > div")
      .first()
      .evaluate((el) => el.getBoundingClientRect().bottom >= innerHeight - 1),
  );
  assert.deepEqual(params().getAll("keep"), ["1", "2"]);
  await page.getByRole("button", { name: "Clear search" }).click();
  await page.waitForFunction(() => !new URLSearchParams(location.search).has("q"));
  assert.ok(await query.evaluate((el) => el === document.activeElement));
  await query.fill("为了明日");
  await page.locator('main a[href$="mainline_1"]').waitFor();
  const slow = "**/api/CN/scores/ssline_1";
  const delayed = Promise.withResolvers();
  await page.route(slow, async (route) => {
    await delayed.promise;
    await route.abort();
  });
  await page.goto(origin + "/CN/scores?q=时间啊");
  await page.locator('main a[href$="/ssline_13_1"]').waitFor();
  await page.getByText("Searching…").waitFor();
  delayed.resolve();
  await page.getByText(/Results may be incomplete/).waitFor();
  await page.unroute(slow);
  assert.equal(await page.locator('main a[href$="/ssline_13_1"]').count(), 1);
  for (const [path, term, suffix] of [
    ["scores", "时间啊，向前！", "ssline_13/ssline_13_1"],
    ["scores/mainline", "黑暗时代上", "mainline_0"],
    ["scores/ssline_1", "生于黑夜", "ssline_1_1"],
    ["scores/ssline_13", "人们，我们", "ssline_13_0"],
    ["archives", "泰拉饭", "events/act36side"],
    ["archives/events", "源石尘", "act17d0"],
    ["archives/events/act17d0", "A-5", "part_5"],
    ["scores/mainline/mainline_0", "射击训练", "part_0"],
  ]) {
    await page.goto(origin + "/CN/" + path);
    await query.fill(term);
    await page.locator('main a[href$="/' + suffix + '"]').waitFor();
    assert.ok(await query.evaluate((el) => el === document.activeElement));
    assert.equal(params().get("q"), term);
    const results =
      path === "archives" || path === "archives/events" ? "main article h2" : "main li h3";
    assert.equal(await page.locator(results).count(), 1, path);
  }
  await query.fill("");
  const storyCards = page.locator('main a[href*="/part_"]');
  await storyCards.last().waitFor();
  await page.waitForFunction(
    () => document.querySelectorAll('main a[href*="/part_"]').length === 7,
  );
  // At this width, fractional tracks can reveal a 1px paper-colored seam despite touching DOM boxes.
  const grid = page.locator("main ol").filter({ has: page.locator('a[href*="/part_"]') });
  await page.setViewportSize({ width: 1698, height: 800 });
  await grid.evaluate((el) => el.scrollIntoView({ block: "start" }));
  await page.waitForFunction(
    () => getComputedStyle(document.querySelector("main > div")).colorScheme !== "dark",
  );
  const row = await grid.screenshot({ animations: "disabled", scale: "css" });
  const hasGap = await grid.evaluate(async (el, png) => {
    const image = new Image();
    image.src = "data:image/png;base64," + png;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    const rect = el.getBoundingClientRect();
    return [...el.children].slice(1, 3).some((cell) => {
      const box = cell.getBoundingClientRect();
      if (box.top - rect.top > 4) throw new Error("Expected a three-column grid");
      const x = Math.round(box.left - rect.left);
      const pixels = ctx.getImageData(x - 3, 8, 6, 16).data;
      return pixels.some((channel, i) => i % 4 === 0 && channel > 200);
    });
  }, row.toString("base64"));
  assert.equal(hasGap, false, "Story card borders must cover fractional column boundaries");
  await page.goto(origin + "/CN/archives/others");
  await page.locator('main select[name="kind"]').selectOption("ref");
  await page.waitForFunction(() => document.querySelectorAll("main article").length === 1);
  assert.equal(params().get("kind"), "ref");
  assert.ok((await page.locator("main article h2").textContent()).includes("activities/a/ref"));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin + "/EN/assets/presentation");
  const tiles = page.locator("main article");
  await tiles.first().locator("img").waitFor();
  assert.equal(await tiles.count(), 37);
  assert.equal(await page.locator('main input[name="page"]').count(), 0);
  await page.waitForFunction(() => document.querySelector("main article img")?.naturalWidth > 0);
  assert.ok(originals.has("0") && !originals.has("17"));
  await tiles.last().scrollIntoViewIfNeeded();
  await tiles.last().locator("img").waitFor();
  await page.waitForFunction(
    () => document.querySelector("main article:last-child img")?.naturalWidth > 0,
  );
  assert.ok(originals.has("36"));
  assert.equal(params().has("page"), false);
  await query.fill("screen-24");
  await page.waitForFunction(() => document.querySelectorAll("main article").length === 1);
  await page.locator('main a[href$="/background/screen-24"] img').waitFor();
  await page.goto(origin + "/CN/orphans");
  await page.locator("main h2").waitFor();
  assert.equal(await query.count(), 0);
  await page.goto(origin + "/EN");
  const title = page.locator("main h1");
  await title.waitFor();
  assert.equal(await title.textContent(), "Arkwaifu");
  const latest = page.locator('section[aria-labelledby="latest-section-title"]');
  await latest.locator("a").waitFor();
  assert.equal(await latest.locator("h2").innerText(), "Updated");
  assert.ok(
    await latest.evaluate(
      (el) =>
        Math.abs(
          el.querySelector("h2").getBoundingClientRect().left - el.getBoundingClientRect().left,
        ) < 2,
    ),
  );
  await page.evaluate(() => document.fonts.ready);
  for (const width of [320, 390, 820, 897, 960, 1024, 1366, 1440]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const fits = await page.evaluate(() => {
      const hero = document.querySelector("main section");
      const word = hero.querySelector("h1");
      const range = new Range();
      range.selectNodeContents(word);
      const mark = hero.lastElementChild;
      const letters = mark.firstElementChild.getBoundingClientRect();
      const panel = mark.getBoundingClientRect();
      const [scores, archives] = [...hero.querySelectorAll("a")].map((el) =>
        el.getBoundingClientRect(),
      );
      const selectors = [...document.querySelectorAll("select")].map((el) =>
        el.getBoundingClientRect(),
      );
      return (
        document.documentElement.scrollWidth <= innerWidth &&
        range.getBoundingClientRect().right <= word.getBoundingClientRect().right + 1 &&
        letters.left >= panel.left - 1 &&
        letters.right <= panel.right + 1 &&
        scores.height >= 44 &&
        archives.height >= 44 &&
        selectors.length === 2 &&
        selectors[0].top === selectors[1].top &&
        (innerWidth !== 390 ||
          document.querySelector("main ol img").getBoundingClientRect().top < innerHeight)
      );
    });
    assert.ok(fits, "Home page fit at " + width);
  }
  await page.keyboard.press("Tab");
  assert.equal(
    await page.evaluate(() => document.activeElement.getAttribute("href")),
    "#main-content",
  );
  await page.keyboard.press("Enter");
  await page.locator("main:focus").waitFor();
  assert.equal(await latest.locator("a").getAttribute("href"), "/EN/scores/arc%20%2F%201/s1");
  assert.equal(await latest.locator("img").count(), 1);
  const galleryIndex = page.locator('main a[href="/EN/galleries"]');
  await galleryIndex.scrollIntoViewIfNeeded();
  assert.ok(await page.evaluate(() => scrollY > 0));
  await galleryIndex.click();
  await query.waitFor();
  await page.waitForFunction(() => scrollY === 0 && document.activeElement.id === "main-content");
  await query.pressSequentially("sunrise", { delay: 15 });
  assert.equal(await query.inputValue(), "sunrise");
  assert.ok(await query.evaluate((el) => el === document.activeElement));
  await page.locator('main select[name="order"]').selectOption("reverse");
  assert.equal(params().get("q"), "sunrise");
  assert.equal(params().get("order"), "reverse");
  await page.locator('main a[href="/EN/galleries/night"]').waitFor({ state: "detached" });
  assert.equal(await page.locator("main article").count(), 1);
  const card = page.locator("main article").first();
  await card.scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelector("main article img")?.naturalWidth > 0);
  assert.equal(await card.locator("img").count(), 1);
  assert.equal(await card.locator("img").getAttribute("src"), origin + "/favicon.png");
  await page.goBack();
  await latest.waitFor();
  assert.equal(params().has("q"), false);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.locator('aside nav a[href="/EN/search"]').click();
  await page.waitForURL("**/EN/search");
  const immediate = "main_0_0_welcome_to_guide";
  await query.fill("");
  await query.pressSequentially(immediate, { delay: 12 });
  await page.waitForFunction(
    (expected) => new URLSearchParams(location.search).get("q") === expected,
    immediate,
  );
  assert.equal(await query.inputValue(), immediate);
  assert.ok(await query.evaluate((el) => el === document.activeElement));
  await page.goto(origin + "/CN");
  await page.locator("#latest-section-title").waitFor();
  assert.equal(await latest.locator("img").count(), 0);
  assert.equal(await page.locator('main img[src=""]').count(), 0);
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log("Built archive passed offline Chromium checks.");
} finally {
  await browser.close();
}
