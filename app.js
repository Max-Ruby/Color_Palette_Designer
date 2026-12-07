"use strict";
/*
 * app.js — Color Picker UI. Depends on color.js (CS).
 *
 * Single canonical state per picker instance: linear-light scene-referred
 * sRGB (D65), possibly out of gamut (SPECIFICATIONS.md §4). Every space's
 * display and every control folds back into that state.
 */

/* ============================== helpers ============================== */

const $ = sel => document.querySelector(sel);

function el(tag, className, text) {
	const e = document.createElement(tag);
	if (className) e.className = className;
	if (text !== undefined) e.textContent = text;
	return e;
}

// Format to n decimals, avoiding "-0.00".
function fx(v, n) {
	let s = Number(v).toFixed(n);
	if (/^-0(\.0+)?$/.test(s)) s = s.slice(1);
	return s;
}

const parseNum = str => {
	const v = parseFloat(String(str).replace(/[°%\s,]/g, m => (m === "," ? "" : m === "." ? "." : "")));
	return Number.isFinite(v) ? v : NaN;
};

/* ============================== state ================================ */

function makeInstance(lin, title) {
	return {
		lin,                       // canonical linear-light sRGB (D65)
		title,
		active: "srgb",
		fields: {},                // space -> { key: input element }
		decimals: {},              // space -> { key: span element } (sRGB only)
		canvases: {},              // space -> canvas element
		panels: {},                // space -> { panel, head summary }
		sliders: {},               // space -> [{key, input, output}]
		cacheData: null,           // { key, img, boundary } for the active plane
		hexInput: null,
		swatch: null,
		oogNote: null,
	};
}

const state = {
	main: makeInstance(CS.hexToLin("#3B82F6"), "Picked color"),
	ref: makeInstance(CS.hexToLin("#E5484D"), "Reference color"),
	theme: { fg: "#202124", bg: "#ffffff" },
	themeMode: null,               // null | "fg" | "bg"
	themeBackupLin: null,
	themeNote: null,
	themeEls: null,
	deltaEls: null,
};

/* ======================= color-space plumbing ======================== */

const SPACES = ["srgb", "hsv", "hsl", "hsi", "lab", "cam16", "oklab"];

const SPACE_META = {
	srgb: {
		title: "sRGB",
		hint: "Strict sRGB · D65 · standard sRGB gamma — the classic Windows-style picker: hue across the square, saturation down it, brightness on the vertical slider. 8-bit values and decimals shown.",
	},
	hsv: {
		title: "HSV",
		hint: "Standard HSV (hue–saturation–value), derived from gamma-encoded sRGB. Drag the hue × saturation wheel; V on the slider. HSV lives inside the gamma-encoded sRGB cube, so the whole wheel is in gamut (the outlined rim is the gamut boundary).",
	},
	hsl: {
		title: "HSL",
		hint: "Standard HSL (hue–saturation–lightness), derived from gamma-encoded sRGB. Drag the hue × saturation wheel; L on the slider. The whole wheel is in gamut (the outlined rim is the gamut boundary).",
	},
	hsi: {
		title: "HSI",
		hint: "Standard image-processing HSI (intensity = mean of RGB; the HSV/HSL transform family of Smith 1978). Drag the hue × saturation wheel; I on the slider. The outlined ring is the sRGB gamut boundary at this intensity — above I ≈ 33% the wheel rim leaves the gamut at high saturations.",
	},
	lab: {
		title: "CIELAB (LCh ab)",
		hint: "CIELAB, 2° observer, D65 white. Drag the a*–b* wheel (hue = angle, C*ab = radius); L* on the slider. The outlined curve is the sRGB gamut boundary at this L*; shaded area is out of gamut. Out-of-gamut typed values are projected by reducing chroma.",
	},
	cam16: {
		title: "CIECAM16 (JCh ab)",
		hint: "CIECAM16 (2016 CIE revision). Fixed conditions: dim surround, L_A = 20 cd/m² (20% of a 100 cd/m² display white), D65 adapting white. Drag the JCh wheel (hue = angle, C = radius); J on the slider. The outlined curve is the sRGB gamut boundary at this J; shaded area is out of gamut.",
	},
	oklab: {
		title: "OKLAB (OKLCH)",
		hint: "OKLAB / OKLCH, D65. Drag the a–b wheel (hue = angle, C = radius); L on the slider. The outlined curve is the sRGB gamut boundary at this L; shaded area is out of gamut. Out-of-gamut typed values are projected by reducing chroma.",
	},
};

const FIELD_DEFS = {
	srgb: [
		{ key: "R", label: "R" },
		{ key: "G", label: "G" },
		{ key: "B", label: "B" },
	],
	hsv: [
		{ key: "H", label: "H (°)" },
		{ key: "S", label: "S (%)" },
		{ key: "V", label: "V (%)" },
	],
	hsl: [
		{ key: "H", label: "H (°)" },
		{ key: "S", label: "S (%)" },
		{ key: "L", label: "L (%)" },
	],
	hsi: [
		{ key: "H", label: "H (°)" },
		{ key: "S", label: "S (%)" },
		{ key: "I", label: "I (%)" },
	],
	lab: [
		{ key: "L", label: "L*" },
		{ key: "C", label: "C*ab" },
		{ key: "h", label: "h°ab" },
		{ key: "a", label: "a*" },
		{ key: "b", label: "b*" },
	],
	cam16: [
		{ key: "J", label: "J" },
		{ key: "C", label: "C" },
		{ key: "h", label: "h°" },
	],
	oklab: [
		{ key: "L", label: "L (0–100)" },
		{ key: "C", label: "C" },
		{ key: "h", label: "h°" },
		{ key: "a", label: "a" },
		{ key: "b", label: "b" },
	],
};

// Field groups for the two dual-form spaces (polar + rectangular).
const FIELD_GROUPS = {
	lab: [
		{ legend: "LCh ab (polar)", keys: ["L", "C", "h"] },
		{ legend: "a*b* (rectangular)", keys: ["a", "b"] },
	],
	oklab: [
		{ legend: "OKLCH (polar)", keys: ["L", "C", "h"] },
		{ legend: "OKLAB a/b (rectangular)", keys: ["a", "b"] },
	],
};

/** Current color as display-convention values for a space. */
function displayVals(lin, space) {
	const g = CS.linToGamma(lin);
	switch (space) {
		case "srgb":
			return g.map(v => CS.clamp(v, 0, 1) * 255);
		case "hsv": {
			const [h, s, v] = CS.rgbToHsv(g);
			return [h, s * 100, v * 100];
		}
		case "hsl": {
			const [h, s, l] = CS.rgbToHsl(g);
			return [h, s * 100, l * 100];
		}
		case "hsi": {
			const [h, s, i] = CS.rgbToHsi(g);
			return [h, s * 100, i * 100];
		}
		case "lab":
			return CS.labToLch(CS.labFromLin(lin));
		case "cam16": {
			const c = CS.cam16FromLin(lin);
			return [c.J, c.C, c.h];
		}
		case "oklab": {
			const lch = CS.oklabToLch(CS.oklabFromLin(lin));
			return [lch[0] * 100, lch[1], lch[2]];
		}
	}
}

/** Formatted strings for the field inputs of a space. */
function formatVals(space, vals) {
	switch (space) {
		case "srgb":
			return vals.map(v => String(Math.round(v)));
		case "hsv":
		case "hsl":
		case "hsi":
			return [fx(vals[0], 1), fx(vals[1], 1), fx(vals[2], 1)];
		case "lab": {
			const [L, C, h] = vals;
			const lab = CS.lchToLab([L, C, h]);
			return [fx(L, 2), fx(C, 2), fx(h, 1), fx(lab[1], 2), fx(lab[2], 2)];
		}
		case "cam16":
			return [fx(vals[0], 2), fx(vals[1], 2), fx(vals[2], 1)];
		case "oklab": {
			const [L, C, h] = vals;
			const ok = CS.lchToOklab([L / 100, C, h]);
			return [fx(L, 2), fx(C, 2), fx(h, 1), fx(ok[1], 2), fx(ok[2], 2)];
		}
	}
}

/** Short summary shown in each panel header. */
function panelSummary(space, vals) {
	switch (space) {
		case "srgb":
			return `${Math.round(vals[0])} ${Math.round(vals[1])} ${Math.round(vals[2])}`;
		case "hsv":
		case "hsl":
		case "hsi":
			return `${fx(vals[0], 1)}° ${fx(vals[1], 1)}% ${fx(vals[2], 1)}%`;
		case "lab":
			return `L* ${fx(vals[0], 1)} · C* ${fx(vals[1], 1)} · h° ${fx(vals[2], 1)}`;
		case "cam16":
			return `J ${fx(vals[0], 1)} · C ${fx(vals[1], 1)} · h° ${fx(vals[2], 1)}`;
		case "oklab":
			return `L ${fx(vals[0], 1)} · C ${fx(vals[1], 3)} · h° ${fx(vals[2], 1)}`;
	}
}

/**
 * Build canonical linear sRGB from display-convention values of a space.
 * When `project` is true (text entry, SPECIFICATIONS.md §3), Lab/OKLAB/CIECAM16
 * values are projected into the sRGB gamut by reducing chroma. Control drags
 * pass false so out-of-gamut exploration remains possible (§5).
 */
function linFromVals(space, vals, project = true) {
	const cl = (v, lo, hi) => CS.clamp(Number.isFinite(v) ? v : lo, lo, hi);
	switch (space) {
		case "srgb":
			return CS.gammaToLin(vals.map(v => cl(v, 0, 255) / 255));
		case "hsv":
			return CS.gammaToLin(CS.hsvToRgb(vals[0], cl(vals[1], 0, 100) / 100, cl(vals[2], 0, 100) / 100));
		case "hsl":
			return CS.gammaToLin(CS.hslToRgb(vals[0], cl(vals[1], 0, 100) / 100, cl(vals[2], 0, 100) / 100));
		case "hsi":
			return CS.gammaToLin(CS.hsiToRgb(vals[0], cl(vals[1], 0, 100) / 100, cl(vals[2], 0, 100) / 100));
		case "lab": {
			const L = cl(vals[0], 0, 100);
			const C = Math.max(0, Number.isFinite(vals[1]) ? vals[1] : 0);
			const h = CS.wrap360(vals[2]);
			if (!project) return CS.linFromLab(CS.lchToLab([L, C, h]));
			// Project into the sRGB gamut (reduce chroma; keep hue & lightness).
			const p = CS.projectLchToSrgb(
				(Ll, Cc, hh) => CS.linFromLab(CS.lchToLab([Ll, Cc, hh])),
				L, C, h,
			);
			return CS.linFromLab(CS.lchToLab(p));
		}
		case "cam16": {
			const J = cl(vals[0], 0, 100);
			const C = Math.max(0, Number.isFinite(vals[1]) ? vals[1] : 0);
			const h = CS.wrap360(vals[2]);
			if (!project) return CS.linFromCam16(J, C, h);
			const p = CS.projectLchToSrgb(
				(JJ, Cc, hh) => CS.linFromCam16(JJ, Cc, hh),
				J, C, h,
			);
			return CS.linFromCam16(p[0], p[1], p[2]);
		}
		case "oklab": {
			const L = cl(vals[0], 0, 100);
			const C = Math.max(0, Number.isFinite(vals[1]) ? vals[1] : 0);
			const h = CS.wrap360(vals[2]);
			const linOf = (Ll, Cc, hh) => CS.linFromOklab(CS.lchToOklab([Ll / 100, Cc, hh]));
			if (!project) return linOf(L, C, h);
			const p = CS.projectLchToSrgb(linOf, L, C, h);
			return linOf(p[0], p[1], p[2]);
		}
	}
}

/**
 * Linear sRGB from a*–b* / a–b rectangular values at fixed L.
 * Used by 2-D plane drags: exact values, no projection (out-of-gamut allowed,
 * per SPECIFICATIONS.md §5).
 */
function linFromRect(space, L, u, v) {
	const Ll = CS.clamp(L, 0, 100);
	if (space === "lab") {
		return CS.linFromLab([Ll, u, v]);
	}
	return CS.linFromOklab([Ll / 100, u, v]);
}

/* ============================ 2-D planes ============================= */

const LAB_RANGE = 128;    // a*, b* plotted range (±128)
const OK_RANGE = 0.32;    // OKLAB a, b plotted range (±0.32)
const CAM_C_MAX = 120;    // CIECAM16 chroma plotted range (0–120)

// Spaces whose 2-D picker is drawn as a wheel (hue = angle, saturation/chroma = radius).
const WHEEL_SPACES = new Set(["hsv", "hsl", "hsi", "lab", "cam16", "oklab"]);

/** Largest radius (in the space's own units) for which inGamut(r) holds. */
function searchRadius(maxR, inGamut) {
	if (inGamut(maxR)) return maxR;
	let lo = 0;
	let hi = maxR;
	for (let i = 0; i < 24; i++) {
		const mid = (lo + hi) / 2;
		if (inGamut(mid)) lo = mid;
		else hi = mid;
	}
	return lo;
}

// Gamut test for gamma-encoded sRGB values (HSV/HSL/HSI operate in gamma space).
const gammaInGamut = c =>
	c[0] >= -1e-4 && c[0] <= 1 + 1e-4 && c[1] >= -1e-4 && c[1] <= 1 + 1e-4 && c[2] >= -1e-4 && c[2] <= 1 + 1e-4;

/** Wheel coordinates: (u,w) canvas fractions -> [hue degrees, radius 0..unclamped]. */
function wheelCoords(u, w) {
	const dx = u - 0.5;
	const dy = w - 0.5;
	return [(Math.atan2(-dy, dx) * (180 / Math.PI) + 360) % 360, 2 * Math.hypot(dx, dy)];
}

const polar = (thDeg, r) => {
	const t = (thDeg * Math.PI) / 180;
	return [r * Math.cos(t), r * Math.sin(t)];
};

/**
 * Describe the 2-D plane for a space at the current color:
 *  - wheel:       true if the plane is a wheel (every space except sRGB)
 *  - square:      true for the classic Win32-style sRGB square picker
 *  - fixed:       label for the held-constant third coordinate
 *  - colorAt(u,v): plane pixel color (u,v in [0,1], v=0 at top)
 *  - marker:      [u,v] of the current color
 *  - pick(u,v):   new display-convention values (or {rect:true,...})
 *  - rimSpace:    space chroma at canvas radius 1 (wheel spaces only)
 *  - edgeAt(th):  wheel edge radius in canvas units at hue angle th
 *  - gamutR(th):  sRGB gamut boundary radius at hue angle th, space units
 */
function planeInfo(lin, space) {
	const g = CS.linToGamma(lin);
	switch (space) {
		case "srgb": {
			// Classic Windows-style picker (comctl32 color dialog): hue across the
			// square, saturation down the square (saturated at the top), and the
			// held value on the vertical brightness slider beside it.
			const [h, s, v] = CS.rgbToHsv(g);
			return {
				square: true,
				fixed: `V = ${fx(v * 100, 1)}%`,
				colorAt: (u, w) => CS.gammaToLin(CS.hsvToRgb(u * 360, 1 - w, v)),
				marker: [h / 360, 1 - s],
				pick: (u, w) => {
					const gg = CS.hsvToRgb(u * 360, 1 - w, v);
					return [gg[0] * 255, gg[1] * 255, gg[2] * 255];
				},
			};
		}
		case "hsv": {
			const [h, s, v] = CS.rgbToHsv(g);
			const coords = (u, w) => {
				const [th, rho] = wheelCoords(u, w);
				return [th, Math.min(rho, 1)];
			};
			return {
				wheel: true,
				fixed: `V = ${fx(v * 100, 1)}%`,
				rimSpace: 1,
				edgeAt: () => 1,
				colorAt: (u, w) => {
					const [th, rho] = coords(u, w);
					return CS.gammaToLin(CS.hsvToRgb(th, rho, v));
				},
				marker: [0.5 + (s * Math.cos((h * Math.PI) / 180)) / 2, 0.5 - (s * Math.sin((h * Math.PI) / 180)) / 2],
				pick: (u, w) => {
					const [th, rho] = coords(u, w);
					return [th, rho * 100, v * 100];
				},
				// HSV is defined on gamma-encoded sRGB: channels always lie in [0,1].
				gamutR: () => 1,
			};
		}
		case "hsl": {
			const [h, s, l] = CS.rgbToHsl(g);
			const coords = (u, w) => {
				const [th, rho] = wheelCoords(u, w);
				return [th, Math.min(rho, 1)];
			};
			return {
				wheel: true,
				fixed: `L = ${fx(l * 100, 1)}%`,
				rimSpace: 1,
				edgeAt: () => 1,
				colorAt: (u, w) => {
					const [th, rho] = coords(u, w);
					return CS.gammaToLin(CS.hslToRgb(th, rho, l));
				},
				marker: [0.5 + (s * Math.cos((h * Math.PI) / 180)) / 2, 0.5 - (s * Math.sin((h * Math.PI) / 180)) / 2],
				pick: (u, w) => {
					const [th, rho] = coords(u, w);
					return [th, rho * 100, l * 100];
				},
				gamutR: () => 1,
			};
		}
		case "hsi": {
			const [h, s, i] = CS.rgbToHsi(g);
			const coords = (u, w) => {
				const [th, rho] = wheelCoords(u, w);
				return [th, Math.min(rho, 1)];
			};
			return {
				wheel: true,
				fixed: `I = ${fx(i * 100, 1)}%`,
				rimSpace: 1,
				edgeAt: () => 1,
				colorAt: (u, w) => {
					const [th, rho] = coords(u, w);
					return CS.gammaToLin(CS.hsiToRgb(th, rho, i));
				},
				marker: [0.5 + (s * Math.cos((h * Math.PI) / 180)) / 2, 0.5 - (s * Math.sin((h * Math.PI) / 180)) / 2],
				pick: (u, w) => {
					const [th, rho] = coords(u, w);
					return [th, rho * 100, i * 100];
				},
				gamutR: th => searchRadius(1, ss => gammaInGamut(CS.hsiToRgb(th, ss, i))),
			};
		}
		case "lab": {
			const lab = CS.labFromLin(lin);
			const L = lab[0];
			const coords = (u, w) => {
				const [th, rho] = wheelCoords(u, w);
				return [th, Math.min(rho, 1)];
			};
			const hLab = (Math.atan2(lab[2], lab[1]) * (180 / Math.PI) + 360) % 360;
			const rhoLab = Math.hypot(lab[1], lab[2]) / LAB_RANGE;
			return {
				wheel: true,
				fixed: `L* = ${fx(L, 2)}`,
				rimSpace: LAB_RANGE,
				edgeAt: () => 1,
				colorAt: (u, w) => {
					const [th, rho] = coords(u, w);
					const [a, b] = polar(th, rho * LAB_RANGE);
					return CS.linFromLab([L, a, b]);
				},
				marker: [
					0.5 + (rhoLab * Math.cos((hLab * Math.PI) / 180)) / 2,
					0.5 - (rhoLab * Math.sin((hLab * Math.PI) / 180)) / 2,
				],
				pick: (u, w) => {
					const [th, rho] = coords(u, w);
					const [a, b] = polar(th, rho * LAB_RANGE);
					return { rect: true, L, a, b };
				},
				gamutR: th => {
					const [ca, sa] = polar(th, 1);
					return searchRadius(LAB_RANGE * 1.6, C => CS.inSrgbGamut(CS.linFromLab([L, C * ca, C * sa])));
				},
			};
		}
		case "cam16": {
			const { J, C, h } = CS.cam16FromLin(lin);
			const coords = (u, w) => {
				const [th, rho] = wheelCoords(u, w);
				return [th, Math.min(rho, 1)];
			};
			return {
				wheel: true,
				fixed: `J = ${fx(J, 2)}`,
				rimSpace: CAM_C_MAX,
				edgeAt: () => 1,
				colorAt: (u, w) => {
					const [th, rho] = coords(u, w);
					return CS.linFromCam16(J, rho * CAM_C_MAX, th);
				},
				marker: [
					0.5 + ((C / CAM_C_MAX) * Math.cos((h * Math.PI) / 180)) / 2,
					0.5 - ((C / CAM_C_MAX) * Math.sin((h * Math.PI) / 180)) / 2,
				],
				pick: (u, w) => {
					const [th, rho] = coords(u, w);
					return [J, rho * CAM_C_MAX, th];
				},
				gamutR: th => searchRadius(240, C => CS.inSrgbGamut(CS.linFromCam16(J, C, th))),
			};
		}
		case "oklab": {
			const ok = CS.oklabFromLin(lin);
			const L = ok[0] * 100;
			const hOk = (Math.atan2(ok[2], ok[1]) * (180 / Math.PI) + 360) % 360;
			const rhoOk = Math.hypot(ok[1], ok[2]) / OK_RANGE;
			const coords = (u, w) => {
				const [th, rho] = wheelCoords(u, w);
				return [th, Math.min(rho, 1)];
			};
			return {
				wheel: true,
				fixed: `L = ${fx(L, 2)}`,
				rimSpace: OK_RANGE,
				edgeAt: () => 1,
				colorAt: (u, w) => {
					const [th, rho] = coords(u, w);
					const [a, b] = polar(th, rho * OK_RANGE);
					return CS.linFromOklab([L / 100, a, b]);
				},
				marker: [
					0.5 + (rhoOk * Math.cos((hOk * Math.PI) / 180)) / 2,
					0.5 - (rhoOk * Math.sin((hOk * Math.PI) / 180)) / 2,
				],
				pick: (u, w) => {
					const [th, rho] = coords(u, w);
					const [a, b] = polar(th, rho * OK_RANGE);
					return { rect: true, L, a, b };
				},
				gamutR: th => {
					const [ca, sa] = polar(th, 1);
					return searchRadius(0.5, r => CS.inSrgbGamut(CS.linFromOklab([L / 100, r * ca, r * sa])));
				},
			};
		}
	}
}

function planeSize() {
	return { w: 340, h: 340 };
}

/**
 * Compute the sRGB gamut boundary for the current wheel, as canvas points:
 *  - pts:  closed polar curve = gamut boundary at the held coordinate
 *  - edge: closed polygon = wheel edge (edgeAt(th); currently a circle for all wheels)
 *  - tint: true if any part of the wheel lies outside the boundary
 * Returns null for the sRGB square (the square is exactly in gamut).
 */
function computeBoundary(info, space, W, H) {
	if (!info.wheel) return null;
	const R = Math.min(W, H) / 2;
	const pts = [];
	const edge = [];
	let inside = false;
	for (let d = 0; d < 360; d++) {
		const rb = info.gamutR(d) / info.rimSpace;
		const re = info.edgeAt(d);
		if (rb < re - 0.004) inside = true;
		const [cb, sb] = polar(d, rb);
		const [ce, se] = polar(d, re);
		pts.push([W / 2 + cb * R, H / 2 - sb * R]);
		edge.push([W / 2 + ce * R, H / 2 - se * R]);
	}
	return { pts, edge, tint: inside };
}

/** Draw the gamut boundary (shaded out-of-gamut region + double-stroked line). */
function drawBoundary(ctx, b, W, H) {
	if (b.tint) {
		ctx.save();
		ctx.fillStyle = "rgba(0,0,0,0.13)";
		ctx.beginPath();
		for (const poly of [b.edge, b.pts]) {
			poly.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
			ctx.closePath();
		}
		ctx.fill("evenodd");
		ctx.restore();
	}
	ctx.beginPath();
	b.pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
	ctx.closePath();
	ctx.lineWidth = 3;
	ctx.strokeStyle = "rgba(255,255,255,0.8)";
	ctx.stroke();
	ctx.lineWidth = 1.25;
	ctx.strokeStyle = "rgba(0,0,0,0.7)";
	ctx.stroke();
}

function renderPlane(inst) {
	const space = inst.active;
	const cv = inst.canvases[space];
	if (!cv) return;
	const ctx = cv.getContext("2d");
	const W = cv.width;
	const H = cv.height;
	const info = planeInfo(inst.lin, space);

	// Plane pixels and gamut boundary depend only on the held-constant
	// coordinate — cache them.
	const key = `${space}|${info.fixed}|${W}x${H}`;
	if (!inst.cacheData || inst.cacheData.key !== key) {
		const img = ctx.createImageData(W, H);
		const shaped = !!info.wheel;
		const R = Math.min(W, H) / 2;
		for (let y = 0; y < H; y++) {
			for (let x = 0; x < W; x++) {
				const i = (y * W + x) * 4;
				if (shaped) {
					const dx = (x - W / 2) / R;
					const dy = (y - H / 2) / R;
					const rho = Math.hypot(dx, dy);
					if (rho > info.edgeAt(((Math.atan2(-dy, dx) * (180 / Math.PI) + 360) % 360))) {
						img.data[i + 3] = 0;
						continue;
					}
				}
				const lin = info.colorAt(x / W, y / H);
				const c = CS.linToGamma(CS.linToClipped(lin));
				img.data[i] = c[0] * 255;
				img.data[i + 1] = c[1] * 255;
				img.data[i + 2] = c[2] * 255;
				img.data[i + 3] = 255;
			}
		}
		inst.cacheData = { key, img, boundary: computeBoundary(info, space, W, H) };
	}
	const { img, boundary } = inst.cacheData;
	ctx.putImageData(img, 0, 0);
	if (boundary) drawBoundary(ctx, boundary, W, H);

	// Current-position marker.
	if (info.marker) {
		const x = CS.clamp(info.marker[0], 0, 1) * W;
		const y = CS.clamp(info.marker[1], 0, 1) * H;
		ctx.beginPath();
		ctx.arc(x, y, 6, 0, 2 * Math.PI);
		ctx.lineWidth = 3;
		ctx.strokeStyle = "rgba(255,255,255,0.9)";
		ctx.stroke();
		ctx.beginPath();
		ctx.arc(x, y, 6, 0, 2 * Math.PI);
		ctx.lineWidth = 1;
		ctx.strokeStyle = "rgba(0,0,0,0.9)";
		ctx.stroke();
	}

	const fixedEl = inst.fixedLabel && inst.fixedLabel[space];
	if (fixedEl) fixedEl.textContent = info.fixed;
}

function attachPlane(inst, space, canvas) {
	let dragging = false;
	const handle = e => {
		const rect = canvas.getBoundingClientRect();
		const u = CS.clamp((e.clientX - rect.left) / rect.width, 0, 1);
		const w = CS.clamp((e.clientY - rect.top) / rect.height, 0, 1);
		const info = planeInfo(inst.lin, space);
		const picked = info.pick(u, w);
		if (picked.rect) {
			inst.lin = linFromRect(space, picked.L, picked.a, picked.b);
		} else {
			inst.lin = linFromVals(space, picked, false);
		}
		render();
	};
	canvas.addEventListener("pointerdown", e => {
		dragging = true;
		canvas.setPointerCapture(e.pointerId);
		handle(e);
		e.preventDefault();
	});
	canvas.addEventListener("pointermove", e => {
		if (dragging) handle(e);
	});
	canvas.addEventListener("pointerup", () => { dragging = false; });
	canvas.addEventListener("pointercancel", () => { dragging = false; });
}

/* ============================== sliders ============================== */

const SLIDER_DEFS = {
	// sRGB: the classic square handles hue/saturation; brightness is the
	// vertical slider (HSV value at the current hue and saturation).
	srgb: [{ key: "V", label: "V", idx: 2, min: 0, max: 100, vertical: true, viaHsvV: true }],
	hsv: [{ key: "V", label: "V", idx: 2, min: 0, max: 100 }],
	hsl: [{ key: "L", label: "L", idx: 2, min: 0, max: 100 }],
	hsi: [{ key: "I", label: "I", idx: 2, min: 0, max: 100 }],
	lab: [{ key: "L*", label: "L*", idx: 0, min: 0, max: 100 }],
	cam16: [{ key: "J", label: "J", idx: 0, min: 0, max: 100 }],
	oklab: [{ key: "L", label: "L", idx: 0, min: 0, max: 100 }],
};

function buildSliders(inst, space, container) {
	const rows = [];
	for (const def of SLIDER_DEFS[space]) {
		const row = el("div", def.vertical ? "slider-row vertical" : "slider-row");
		const label = el("label", null, def.label);
		const input = document.createElement("input");
		input.type = "range";
		input.min = def.min;
		input.max = def.max;
		input.step = 0.1;
		const output = el("output");
		row.append(label, input, output);
		container.appendChild(row);

		const apply = value => {
			if (def.viaHsvV) {
				// sRGB brightness slider: HSV value at the current hue/saturation.
				const gc = CS.linToGamma(inst.lin).map(x => CS.clamp(x, 0, 1));
				const [h, s] = CS.rgbToHsv(gc);
				inst.lin = CS.gammaToLin(CS.hsvToRgb(h, s, value / 100));
				render();
				return;
			}
			const vals = displayVals(inst.lin, space);
			vals[def.idx] = value;
			// Sliders are controls, not text entry: exact values, no projection.
			inst.lin = linFromVals(space, vals, false);
			render();
		};
		input.addEventListener("input", () => apply(parseFloat(input.value)));
		rows.push({ def, input, output });
	}
	inst.sliders[space] = rows;
}

function renderSliders(inst, space) {
	const rows = inst.sliders[space];
	if (!rows) return;
	const vals = displayVals(inst.lin, space);
	for (const { def, input, output } of rows) {
		let v;
		if (def.viaHsvV) {
			const gc = CS.linToGamma(inst.lin).map(x => CS.clamp(x, 0, 1));
			v = CS.rgbToHsv(gc)[2] * 100;
		} else {
			v = vals[def.idx];
		}
		if (document.activeElement !== input) input.value = v;
		output.textContent = fx(v, 1);
	}
}

/* ============================ field inputs =========================== */

function commitFields(inst, space, changedKey) {
	const F = inst.fields[space];
	const num = key => parseNum(F[key].value);
	const cur = displayVals(inst.lin, space);
	const orCur = (v, i) => (Number.isFinite(v) ? v : cur[i]);
	let vals;
	if (space === "lab" || space === "oklab") {
		if (changedKey === "a" || changedKey === "b") {
			// Rectangular group was edited: rebuild polar values from L, a, b.
			const L = orCur(num("L"), 0);
			const a = Number.isFinite(num("a")) ? num("a") : 0;
			const b = Number.isFinite(num("b")) ? num("b") : 0;
			const lch =
				space === "lab"
					? CS.labToLch([L, a, b])
					: (() => { const o = CS.oklabToLch([L / 100, a, b]); return [o[0] * 100, o[1], o[2]]; })();
			vals = lch;
		} else {
			// Polar group (or shared L) was edited.
			vals = [orCur(num("L"), 0), orCur(num("C"), 1), orCur(num("h"), 2)];
		}
	} else {
		vals = FIELD_DEFS[space].map((d, i) => orCur(num(d.key), i));
	}
	inst.lin = linFromVals(space, vals);
	render();
}

function buildFields(inst, space, container) {
	inst.fields[space] = {};
	inst.decimals[space] = {};

	const groups = FIELD_GROUPS[space] || [{ legend: null, keys: FIELD_DEFS[space].map(d => d.key) }];
	for (const group of groups) {
		const fieldset = el("fieldset", "field-group");
		if (group.legend) {
			const legend = el("legend", null, group.legend);
			fieldset.appendChild(legend);
		}
		for (const key of group.keys) {
			const def = FIELD_DEFS[space].find(d => d.key === key);
			const wrap = el("span", "field");
			const label = el("label", null, def.label);
			const input = document.createElement("input");
			input.type = "text";
			input.inputMode = "decimal";
			input.setAttribute("aria-label", `${SPACE_META[space].title} ${def.label}`);
			label.htmlFor = (input.id = `f-${inst.title.replace(/\W+/g, "-")}-${space}-${key}`);
			wrap.append(label, input);

			if (space === "srgb") {
				const dec = el("span", "decimal");
				inst.decimals[space][key] = dec;
				wrap.appendChild(dec);
			}

			input.addEventListener("change", () => commitFields(inst, space, key));
			fieldset.appendChild(wrap);
			inst.fields[space][key] = input;
		}
		container.appendChild(fieldset);
	}
}

function renderFields(inst, space) {
	const vals = displayVals(inst.lin, space);
	const strs = formatVals(space, vals);
	const defs = FIELD_DEFS[space];
	defs.forEach((d, i) => {
		const input = inst.fields[space][d.key];
		if (document.activeElement !== input) input.value = strs[i];
	});
	if (space === "srgb") {
		const g = CS.linToGamma(inst.lin);
		["R", "G", "B"].forEach((k, i) => {
			inst.decimals[space][k].textContent = fx(CS.clamp(g[i], 0, 1), 3);
		});
	}
}

/* ========================= picker construction ======================= */

function buildPicker(section, inst) {
	section.appendChild(el("h2", null)).textContent = inst.title;
	// (h2 is appended above; keep a reference for clarity)
	const head = el("div", "picker-head");

	inst.swatch = el("div", "swatch");
	inst.hexInput = document.createElement("input");
	inst.hexInput.type = "text";
	inst.hexInput.className = "hex";
	inst.hexInput.spellcheck = false;
	inst.hexInput.setAttribute("aria-label", "Hex color");
	inst.hexInput.addEventListener("change", () => {
		const lin = CS.hexToLin(inst.hexInput.value);
		if (lin) {
			inst.lin = lin;
			render();
		}
	});
	inst.oogNote = el("span", "oog-note", "⚠ Outside the sRGB gamut — swatch shows the clipped approximation.");

	head.append(inst.swatch, inst.hexInput, inst.oogNote);

	const themeNote = el("p", "theme-mode-note");
	inst.themeNote = themeNote;

	const panels = el("div", "panels");
	inst.fixedLabel = {};

	for (const space of SPACES) {
		const panel = el("div", "panel");
		const headBtn = el("button", "panel-head");
		headBtn.type = "button";
		const titleEl = el("span", null, SPACE_META[space].title);
		const summaryEl = el("span", "summary");
		headBtn.append(titleEl, summaryEl);
		headBtn.addEventListener("click", () => setActive(inst, space));

		const body = el("div", "panel-body");
		const planeWrap = el("div", "plane-wrap" + (space === "srgb" ? " nowrap" : ""));

		const { w, h } = planeSize(space);
		const canvas = document.createElement("canvas");
		canvas.className = WHEEL_SPACES.has(space) ? "plane wheel" : "plane square";
		canvas.width = w;
		canvas.height = h;
		canvas.setAttribute("aria-label", `${SPACE_META[space].title} 2-D picker`);
		planeWrap.appendChild(canvas);
		inst.canvases[space] = canvas;
		attachPlane(inst, space, canvas);

		const side = el("div", space === "srgb" ? "controls-side slider-col" : "controls-side");
		const fixed = el("p", "plane-hint");
		inst.fixedLabel[space] = fixed;
		side.appendChild(fixed);
		buildSliders(inst, space, side);
		planeWrap.appendChild(side);
		body.appendChild(planeWrap);

		const hint = el("p", "plane-hint", SPACE_META[space].hint);
		body.appendChild(hint);

		const fields = el("div", "fields");
		buildFields(inst, space, fields);
		body.appendChild(fields);

		panel.append(headBtn, body);
		panels.appendChild(panel);
		inst.panels[space] = { panel, summary: summaryEl };
	}

	section.append(head, themeNote, panels);
	setActive(inst, inst.active);
}

function setActive(inst, space) {
	inst.active = space;
	inst.cacheData = null; // force plane redraw for the new space
	for (const s of SPACES) {
		inst.panels[s].panel.classList.toggle("active", s === space);
	}
	renderInstance(inst);
}

function renderInstance(inst) {
	const hex = CS.linToHex(inst.lin);
	inst.swatch.style.background = hex;
	if (document.activeElement !== inst.hexInput) inst.hexInput.value = hex;
	inst.oogNote.classList.toggle("visible", CS.outOfGamut(inst.lin));

	for (const space of SPACES) {
		const vals = displayVals(inst.lin, space);
		inst.panels[space].summary.textContent = panelSummary(space, vals);
		renderFields(inst, space);
		if (space === inst.active) {
			renderPlane(inst);
			renderSliders(inst, space);
		}
	}
}

/* ============================= ΔE section ============================ */

function buildDeltaE(section) {
	section.appendChild(el("h2", "card-title", "Color difference"));
	section.appendChild(
		el(
			"p",
			"help",
			"Perceptual difference between the picked color and the reference color. " +
				"Edit the reference with its own picker above.",
		),
	);

	const grid = el("div", "delta-grid");

	const mkEnd = label => {
		const end = el("div", "delta-end");
		const sw = el("div", "swatch");
		const txt = el("div");
		txt.appendChild(el("div", null, label));
		const hexEl = el("div", null);
		hexEl.style.font = "12px ui-monospace, monospace";
		hexEl.style.color = "var(--muted)";
		txt.appendChild(hexEl);
		end.append(sw, txt);
		grid.appendChild(end);
		return { sw, hexEl };
	};

	const mainEnd = mkEnd("Picked");
	const refEnd = mkEnd("Reference");

	const metrics = el("div", "delta-metrics");
	const mkMetric = caption => {
		const m = el("div", "metric");
		const value = el("span", "value", "—");
		const cap = el("span", "caption", caption);
		m.append(value, cap);
		metrics.appendChild(m);
		return value;
	};
	const v2000 = mkMetric("CIEDE2000 ΔE₀₀ (primary)");
	const vAb = mkMetric("CIELAB ΔE*ab (D65, 2°)");
	const vOk = mkMetric("OKLAB ΔE");
	grid.appendChild(metrics);

	section.appendChild(grid);
	section.appendChild(
		el(
			"p",
			"delta-legend",
			"ΔE₀₀ guides: < 1–2 imperceptible to close observation · 2–10 noticeable · " +
				"> 10 clearly different. OKLAB ΔE is a plain Euclidean distance in OKLAB.",
		),
	);

	state.deltaEls = { mainEnd, refEnd, v2000, vAb, vOk };
}

function renderDeltaE() {
	const { mainEnd, refEnd, v2000, vAb, vOk } = state.deltaEls;
	const mainLin = state.main.lin;
	const refLin = state.ref.lin;

	mainEnd.sw.style.background = CS.linToHex(mainLin);
	mainEnd.hexEl.textContent = CS.linToHex(mainLin);
	refEnd.sw.style.background = CS.linToHex(refLin);
	refEnd.hexEl.textContent = CS.linToHex(refLin);

	const lab1 = CS.labFromLin(mainLin);
	const lab2 = CS.labFromLin(refLin);
	const ok1 = CS.oklabFromLin(mainLin);
	const ok2 = CS.oklabFromLin(refLin);

	v2000.textContent = fx(CS.deltaE2000(lab1, lab2), 2);
	vAb.textContent = fx(CS.deltaEAb(lab1, lab2), 2);
	vOk.textContent = fx(CS.deltaEOk(ok1, ok2), 2);
}

/* ============================= theme ================================= */

function currentThemePreview() {
	if (state.themeMode === "fg") {
		return { fg: CS.linToHex(state.main.lin), bg: state.theme.bg };
	}
	if (state.themeMode === "bg") {
		return { fg: state.theme.fg, bg: CS.linToHex(state.main.lin) };
	}
	return { ...state.theme };
}

function applyThemeVars() {
	const t = currentThemePreview();
	const root = document.documentElement.style;
	root.setProperty("--app-fg", t.fg);
	root.setProperty("--app-bg", t.bg);
}

function enterThemeMode(mode) {
	state.themeMode = mode;
	state.themeBackupLin = [...state.main.lin];
	// Point the main picker at the proposed theme color.
	const proposed = mode === "fg" ? state.theme.fg : state.theme.bg;
	state.main.lin = CS.hexToLin(proposed);
	render();
}

function applyTheme() {
	const hex = CS.linToHex(state.main.lin);
	if (state.themeMode === "fg") state.theme.fg = hex;
	else if (state.themeMode === "bg") state.theme.bg = hex;
	state.themeMode = null;
	state.themeBackupLin = null;
	render();
}

function cancelThemeMode() {
	if (state.themeBackupLin) state.main.lin = state.themeBackupLin;
	state.themeMode = null;
	state.themeBackupLin = null;
	render();
}

function buildTheme(section) {
	section.appendChild(el("h2", "card-title", "App theme"));
	section.appendChild(
		el(
			"p",
			"help",
			"Choose the app's text and background colors with the picker itself. " +
				"The whole chrome restyles live while editing, but the theme is only " +
				"applied after you confirm in the preview step.",
		),
	);

	const current = el("div", "theme-current");
	const mkChip = label => {
		const chip = el("span", "chip");
		const dot = el("span", "dot");
		const txt = el("span");
		chip.append(dot, txt);
		current.appendChild(chip);
		return { dot, txt };
	};
	const fgChip = mkChip("fg");
	const bgChip = mkChip("bg");
	section.appendChild(current);

	const actions = el("div", "theme-actions");
	const btnFg = el("button", "btn", "Set text color…");
	const btnBg = el("button", "btn", "Set background color…");
	btnFg.type = btnBg.type = "button";
	btnFg.addEventListener("click", () => enterThemeMode("fg"));
	btnBg.addEventListener("click", () => enterThemeMode("bg"));
	actions.append(btnFg, btnBg);
	section.appendChild(actions);

	const confirm = el("div", "theme-actions");
	const btnApply = el("button", "btn primary", "Apply theme");
	const btnCancel = el("button", "btn", "Cancel");
	btnApply.type = btnCancel.type = "button";
	btnApply.addEventListener("click", applyTheme);
	btnCancel.addEventListener("click", cancelThemeMode);
	confirm.append(btnApply, btnCancel);
	confirm.style.display = "none";
	section.appendChild(confirm);

	const preview = el("div", "theme-preview");
	const h = el("p", "sample-heading", "The quick brown fox jumps over the lazy dog");
	const p1 = el("p", null, "Sample text on the proposed background — 0123456789. " +
		"Everything in the app (backgrounds, borders, labels) follows these two colors.");
	const p2 = el("p", "sample-muted", "Muted secondary text remains readable too.");
	preview.append(h, p1, p2);
	preview.style.display = "none";
	section.appendChild(preview);

	state.themeEls = { fgChip, bgChip, btnFg, btnBg, confirm, preview };
}

function renderTheme() {
	const { fgChip, bgChip, btnFg, btnBg, confirm, preview } = state.themeEls;
	fgChip.dot.style.background = state.theme.fg;
	fgChip.txt.textContent = `Text ${state.theme.fg.toUpperCase()}`;
	bgChip.dot.style.background = state.theme.bg;
	bgChip.txt.textContent = `Background ${state.theme.bg.toUpperCase()}`;

	const editing = state.themeMode !== null;
	btnFg.disabled = editing;
	btnBg.disabled = editing;
	confirm.style.display = editing ? "flex" : "none";
	preview.style.display = editing ? "block" : "none";

	if (editing) {
		const t = currentThemePreview();
		preview.style.color = t.fg;
		preview.style.background = t.bg;
	}

	// Note inside the picked-color picker.
	const note = state.main.themeNote;
	if (state.themeMode) {
		const what = state.themeMode === "fg" ? "app text color" : "app background color";
		note.textContent = `Theme editing: the picked-color picker above now edits the proposed ${what}. Check the preview, then Apply or Cancel.`;
		note.classList.add("visible");
	} else {
		note.classList.remove("visible");
	}
}

/* ============================== render =============================== */

function render() {
	applyThemeVars();
	renderInstance(state.main);
	renderInstance(state.ref);
	renderDeltaE();
	renderTheme();
}

/* Exposed for tests / debugging; harmless in the browser. */
if (typeof window !== "undefined") {
	window.APP = { state, planeInfo, planeSize, computeBoundary, CS };
}

/* =============================== init ================================ */

document.addEventListener("DOMContentLoaded", () => {
	buildPicker($("#picker-main"), state.main);
	buildPicker($("#picker-ref"), state.ref);
	buildDeltaE($("#delta-e"));
	buildTheme($("#theme"));

	// The h2 titles were added in buildPicker; make them card titles.
	for (const sel of ["#picker-main", "#picker-ref"]) {
		const h2 = $(sel + " h2");
		if (h2) h2.className = "card-title";
	}

	render();
});