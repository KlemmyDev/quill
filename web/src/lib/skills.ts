import { request } from "./api";

export interface Skill {
	id: string;
	title: string;
	summary: string;
	keywords: string[];
	body: string;
	builtin: boolean;
	on: boolean;
	/** Added to every artifact, whatever it is. */
	base: boolean;
}

export interface SkillDraft {
	title: string;
	summary: string;
	keywords: string;
	body: string;
}

export interface SkillTry {
	artifact: boolean;
	skills: string[];
	tokens: number;
}

export const skillsApi = {
	list: () => request<{ skills: Skill[] }>("GET", "/admin/skills"),
	toggle: (id: string, on: boolean) =>
		request<{ ok: true }>("PUT", `/admin/skills/${encodeURIComponent(id)}/on`, {
			on,
		}),
	create: (d: SkillDraft) => request<Skill>("POST", "/admin/skills", d),
	update: (id: string, d: SkillDraft) =>
		request<Skill>("PUT", `/admin/skills/${encodeURIComponent(id)}`, d),
	remove: (id: string) =>
		request<{ ok: true }>("DELETE", `/admin/skills/${encodeURIComponent(id)}`),
	tryIt: (text: string, kid: boolean) =>
		request<SkillTry>(
			"GET",
			`/admin/skills/try?text=${encodeURIComponent(text)}&kid=${kid}`,
		),
};

/** A small page that shows off the Quill Kit, for the Skills tab preview. */
export const KIT_SAMPLE = `<body class="k-theme-grape">
<main class="k-page k-stack">
  <header class="k-hero"><span class="k-eyebrow">Fractions</span><h1>Which is bigger?</h1><p>Tap the bigger fraction.</p></header>
  <div class="k-progress"><span style="--v:40%"></span></div>
  <div class="k-grid">
    <div class="k-card k-center"><div class="k-pie" style="--n:3;--d:4;--size:96px"></div><h2><span class="k-frac"><span>3</span><span>4</span></span></h2></div>
    <div class="k-card k-center"><div class="k-pie" style="--n:2;--d:3;--size:96px"></div><h2><span class="k-frac"><span>2</span><span>3</span></span></h2></div>
  </div>
  <div class="k-choices" id="c">
    <button class="k-choice" data-right="1">3/4 is bigger</button>
    <button class="k-choice">2/3 is bigger</button>
  </div>
  <div id="f" class="k-feedback good k-hide">Nice thinking! 9/12 is more than 8/12.</div>
</main>
<script>
document.querySelectorAll("#c .k-choice").forEach(function (b) {
  b.onclick = function () {
    var right = !!b.dataset.right;
    Kit.mark(b, right, document.querySelector("[data-right]"));
    var f = document.getElementById("f");
    f.className = "k-feedback " + (right ? "good" : "bad");
    f.textContent = right ? "Nice thinking! 9/12 is more than 8/12." : "Not quite: 3/4 is 9/12 and 2/3 is 8/12.";
    if (right) Kit.celebrate();
  };
});
</script>
</body>`;
