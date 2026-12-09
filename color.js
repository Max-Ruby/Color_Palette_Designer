"use strict";
/*
 * color.js — hand-written, zero-dependency color science for the Color Picker.
 *
 * Canonical state: linear-light, scene-referred sRGB (D65), components may be
 * outside [0,1] (out-of-gamut colors are kept at full precision; the swatch
 * shows a clipped sRGB approximation plus a note, per SPECIFICATIONS.md §5).
 *
 * Color-space notes (see SPECIFICATIONS.md):
 *  - sRGB: strict sRGB, D65, standard sRGB transfer function, 8-bit + decimal.
 *  - HSV/HSL: standard definitions, computed on gamma-encoded sRGB values
 *    (the usual convention, e.g. CSS Color 4 and Gonzalez & Woods).
 *  - HSI: the standard image-processing HSI (intensity = mean of RGB;
 *    saturation = 1 - 3*min/(R+G+B); hue from the RGB-cube hexcone).
 *    Provenance: a variant of the HSV/HSL transform family introduced by
 *    Alvy Ray Smith, "Color Gamut Transform Pairs" (SIGGRAPH 1978); the
 *    canonical equations are those of Gonzalez & Woods, "Digital Image
 *    Processing" (also eqs. 8-13 of the 2025 color-models review in Papers/).
 *    (The previous "Hume 2002" attribution was incorrect — see SPECIFICATIONS.md.)
 *  - CIELAB: 2° observer, D65 white point (web-tool convention).
 *  - CIECAM16: the 2016 CIE revision of the CAM solution (the CAM16/CIECAM16
 *    comprehensive color solution of Li, Luo, Cui & Melgosa — not the older
 *    CIECAM02). Hard-coded viewing conditions per SPECIFICATIONS.md §2:
 *      surround: dim (F = 0.9, c = 0.59, NC = 0.9)
 *      adapting luminance L_A = 20 cd/m^2 — i.e. 20% of a 100 cd/m^2
 *        display white ("typical office/display viewing"); the adapting
 *        background Y_b is likewise 20 cd/m^2, giving n = Y_b/Y_w = 0.2
 *      adapting field / white point: D65
 *    Formulas follow the CAM16 paper as cross-checked against the
 *    colour-science Python package and colorjs.io reference implementations.
 *  - OKLAB/OKLCH: Ottosson's OKLAB, D65-consistent.
 *  - CIEDE2000: Sharma, Wu & Dalal (2005) formulation.
 */

const CS = (() => {
	const EPS = 1e-10;

	const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
	const rad = d => (d * Math.PI) / 180;
	const deg = r => (r * 180) / Math.PI;
	const wrap360 = h => ((h % 360) + 360) % 360;

	// ------------------------------------------------------------------
	// sRGB transfer function (gamma)
	// ------------------------------------------------------------------
	function encodeGamma(v) {
		const s = v < 0 ? -1 : 1;
		const a = Math.abs(v);
		return s * (a > 0.0031308 ? 1.055 * a ** (1 / 2.4) - 0.055 : 12.92 * a);
	}
	function decodeGamma(v) {
		const s = v < 0 ? -1 : 1;
		const a = Math.abs(v);
		return s * (a <= 0.04045 ? a / 12.92 : ((a + 0.055) / 1.055) ** 2.4);
	}
	const linToGamma = rgb => rgb.map(encodeGamma);
	const gammaToLin = rgb => rgb.map(decodeGamma);

	// ------------------------------------------------------------------
	// Matrix helper
	// ------------------------------------------------------------------
	const mulM3 = (m, v) => [
		m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
		m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
		m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
	];

	// ------------------------------------------------------------------
	// CIE XYZ (D65) <-> linear sRGB (official matrices, 8+ decimal places)
	// ------------------------------------------------------------------
	const RGB_TO_XYZ = [
		[0.41239079926595934, 0.357584339383878, 0.1804807884018343],
		[0.21263900587151027, 0.715168678767756, 0.07219231536073371],
		[0.01933081871559182, 0.11919477979462598, 0.9505321522496607],
	];
	const XYZ_TO_RGB = [
		[3.2409699419045226, -1.537383177570094, -0.4986107602930034],
		[-0.9692436362808796, 1.8759675015077202, 0.04155505740717559],
		[0.05563007969699366, -0.20397695888897652, 1.0569715142428786],
	];

	const linRgbToXyz = rgb => mulM3(RGB_TO_XYZ, rgb);
	const xyzToLinRgb = xyz => mulM3(XYZ_TO_RGB, xyz);

	// ------------------------------------------------------------------
	// CIELAB (2° observer, D65 white)
	// ------------------------------------------------------------------
	const WHITE_D65 = [0.9504559282, 1.0, 1.0890577507]; // from x=0.3127, y=0.3290
	const LAB_E = 216 / 24389;
	const LAB_K = 24389 / 27;

	function xyzToLab(xyz) {
		const f = t => (t > LAB_E ? Math.cbrt(t) : (LAB_K * t + 16) / 116);
		const fx = f(xyz[0] / WHITE_D65[0]);
		const fy = f(xyz[1] / WHITE_D65[1]);
		const fz = f(xyz[2] / WHITE_D65[2]);
		return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
	}
	function labToXyz(lab) {
		const fy = (lab[0] + 16) / 116;
		const fx = fy + lab[1] / 500;
		const fz = fy - lab[2] / 200;
		const finv = t => (t ** 3 > LAB_E ? t ** 3 : (116 * t - 16) / LAB_K);
		return [finv(fx) * WHITE_D65[0], finv(fy) * WHITE_D65[1], finv(fz) * WHITE_D65[2]];
	}

	const labFromLin = lin => xyzToLab(linRgbToXyz(lin));
	const linFromLab = lab => xyzToLinRgb(labToXyz(lab));

	// ------------------------------------------------------------------
	// LCh(ab)
	// ------------------------------------------------------------------
	const labToLch = lab => {
		const c = Math.hypot(lab[1], lab[2]);
		let h = c < EPS ? 0 : deg(Math.atan2(lab[2], lab[1]));
		if (h < 0) h += 360;
		return [lab[0], c, h];
	};
	const lchToLab = lch => [
		lch[0],
		lch[1] * Math.cos(rad(lch[2])),
		lch[1] * Math.sin(rad(lch[2])),
	];

	// ------------------------------------------------------------------
	// OKLAB / OKLCH (Ottosson; D65-consistent)
	// ------------------------------------------------------------------
	const OK_M1 = [
		[0.4122214708, 0.5363325363, 0.0514459929],
		[0.2119034982, 0.6806995451, 0.1073969566],
		[0.0883024619, 0.2817188376, 0.6299787005],
	];
	const OK_M2 = [
		[0.2104542553, 0.793617785, -0.0040720468],
		[1.9779984951, -2.4285929374, 0.4505937099],
		[0.0259040371, 0.7827717662, -0.808675766],
	];
	const OK_M1I = [
		[4.0767416621, -3.3077115913, 0.2309699292],
		[-1.2684380046, 2.6097574011, -0.3413193965],
		[-0.0041960863, -0.7034186147, 1.707614701],
	];
	const OK_M2I = [
		[1.0, 0.3963377774, 0.2158037573],
		[1.0, -0.1055613458, -0.0638541728],
		[1.0, -0.0894841775, -1.2914855483],
	];

	function oklabFromLin(lin) {
		const lms = mulM3(OK_M1, lin).map(Math.cbrt);
		return mulM3(OK_M2, lms);
	}
	function linFromOklab(ok) {
		const lms = mulM3(OK_M2I, ok).map(v => v ** 3);
		return mulM3(OK_M1I, lms);
	}
	const oklabToLch = ok => {
		const c = Math.hypot(ok[1], ok[2]);
		let h = c < EPS ? 0 : deg(Math.atan2(ok[2], ok[1]));
		if (h < 0) h += 360;
		return [ok[0], c, h];
	};
	const lchToOklab = lch => [
		lch[0],
		lch[1] * Math.cos(rad(lch[2])),
		lch[1] * Math.sin(rad(lch[2])),
	];

	// ------------------------------------------------------------------
	// HSV (standard, on gamma-encoded sRGB)
	// ------------------------------------------------------------------
	function rgbToHsv(rgb) {
		const [r, g, b] = rgb;
		const max = Math.max(r, g, b);
		const min = Math.min(r, g, b);
		const d = max - min;
		let h = 0;
		if (d !== 0) {
			if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
			else if (max === g) h = (b - r) / d + 2;
			else h = (r - g) / d + 4;
			h *= 60;
		}
		const s = max !== 0 ? d / max : 0;
		return [wrap360(h), s, max];
	}
	function hsvToRgb(h, s, v) {
		h = wrap360(h);
		s = clamp(s, 0, 1);
		v = clamp(v, 0, 1);
		const f = n => {
			const k = (n + h / 60) % 6;
			return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
		};
		return [f(5), f(3), f(1)];
	}

	// ------------------------------------------------------------------
	// HSL (standard, on gamma-encoded sRGB)
	// ------------------------------------------------------------------
	function rgbToHsl(rgb) {
		const [r, g, b] = rgb;
		const max = Math.max(r, g, b);
		const min = Math.min(r, g, b);
		const l = (max + min) / 2;
		const d = max - min;
		let h = 0;
		let s = 0;
		if (d !== 0) {
			s = l === 0 || l === 1 ? 0 : d / (1 - Math.abs(2 * l - 1));
			if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
			else if (max === g) h = (b - r) / d + 2;
			else h = (r - g) / d + 4;
			h *= 60;
		}
		return [wrap360(h), s, l];
	}
	function hslToRgb(h, s, l) {
		h = wrap360(h);
		s = clamp(s, 0, 1);
		l = clamp(l, 0, 1);
		const f = n => {
			const k = (n + h / 30) % 12;
			const a = s * Math.min(l, 1 - l);
			return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
		};
		return [f(0), f(8), f(4)];
	}

	// ------------------------------------------------------------------
	// HSI (standard image-processing HSI, on gamma-encoded sRGB)
	//   I = (R+G+B)/3,  S = 1 - 3*min/(R+G+B),  hue from the RGB hexcone.
	// See header comment for provenance (Smith 1978 family; Gonzalez & Woods).
	// ------------------------------------------------------------------
	function rgbToHsi(rgb) {
		const [r, g, b] = rgb;
		const sum = r + g + b;
		const i = sum / 3;
		const mn = Math.min(r, g, b);
		const s = sum !== 0 ? 1 - (3 * mn) / sum : 0;
		let h = 0;
		const num = 0.5 * (r - g + r - b);
		const denSq = (r - g) ** 2 + (r - b) * (g - b);
		if (denSq > 0) {
			const th = deg(Math.acos(clamp(num / Math.sqrt(denSq), -1, 1)));
			h = b <= g ? th : 360 - th;
		}
		return [wrap360(h), clamp(s, 0, 1), i];
	}
	function hsiToRgb(h, s, i) {
		h = wrap360(h);
		s = clamp(s, 0, 1);
		const sector = Math.floor(h / 120);
		const hs = rad(h - 120 * sector);
		const denom = Math.cos(Math.PI / 3 - hs); // cos(60° - H_sector)
		const mid = i * (1 + (s * Math.cos(hs)) / denom);
		const low = i * (1 - s);
		let r, g, b;
		if (sector === 0) {
			b = low; r = mid; g = 3 * i - (r + b);
		} else if (sector === 1) {
			r = low; g = mid; b = 3 * i - (g + r);
		} else {
			g = low; b = mid; r = 3 * i - (b + g);
		}
		return [r, g, b];
	}

	// ------------------------------------------------------------------
	// CIECAM16 / CAM16 (2016 comprehensive color solution)
	// Hard-coded viewing conditions (SPECIFICATIONS.md §2):
	//   dim surround; L_A = 20 cd/m^2 (= 20% of a 100 cd/m^2 display white);
	//   Y_b = 20 cd/m^2 (n = 0.2); D65 adapting white; no illuminant
	//   discounting (fully adapted eye assumed is NOT assumed — the standard
	//   CAM16 degree-of-adaptation formula is applied).
	// ------------------------------------------------------------------
	const CAM = (() => {
		const CAT16 = [
			[0.401288, 0.650173, -0.051461],
			[-0.250268, 1.204414, 0.045854],
			[-0.002079, 0.048952, 0.953127],
		];
		const CAT16I = [
			[1.8620678550872327, -1.0112546305316843, 0.14918677544445175],
			[0.38752654323613717, 0.6214474419314753, -0.008973985167612518],
			[-0.015841498849333856, -0.03412293802851557, 1.0499644368778496],
		];
		const M1 = [
			[460.0, 451.0, 288.0],
			[460.0, -891.0, -261.0],
			[460.0, -220.0, -6300.0],
		];
		const ADAPTED = 0.42;

		const spow = (x, p) => Math.sign(x) * Math.abs(x) ** p;
		const zdiv = (a, b) => (b === 0 ? 0 : a / b);

		// Build the viewing-condition environment.
		function environment(refWhite, la, yb) {
			const env = {};
			const xyzW = refWhite.map(c => c * 100); // Y_w = 100 cd/m^2
			const yw = xyzW[1];
			// Dim surround (CIECAM16 surround parameters)
			const F = 0.9, c = 0.59, NC = 0.9;
			env.c = c;
			env.NC = NC;

			const k = 1 / (5 * la + 1);
			const k4 = k ** 4;
			env.fl = k4 * la + 0.1 * (1 - k4) * (1 - k4) * Math.cbrt(5 * la);
			env.flRoot = env.fl ** 0.25;

			env.n = yb / yw;
			env.z = 1.48 + Math.sqrt(env.n);
			env.nbb = 0.725 * env.n ** -0.2;
			env.ncb = env.nbb;

			// Degree of adaptation (CAM16 formula)
			const d = clamp(F * (1 - (1 / 3.6) * Math.exp((-la - 42) / 92)), 0, 1);
			const rgbW = mulM3(CAT16, xyzW);
			env.dRgb = rgbW.map(cc => 1 + d * (yw / cc - 1));
			env.dRgbInv = env.dRgb.map(v => 1 / v);

			// Achromatic response to the adapting white
			const rgbCW = rgbW.map((cc, i) => cc * env.dRgb[i]);
			const rgbAW = adapt(rgbCW, env.fl);
			env.aW = env.nbb * (2 * rgbAW[0] + rgbAW[1] + 0.05 * rgbAW[2]);
			return env;
		}

		// Nonlinear perceived lightness response
		function adapt(coords, fl) {
			return coords.map(cc => {
				const x = (fl * Math.abs(cc) * 0.01) ** ADAPTED;
				return (400 * Math.sign(cc) * x) / (x + 27.13);
			});
		}
		function unadapt(coords, fl) {
			const constant = (100 / fl) * 27.13 ** (1 / ADAPTED);
			return coords.map(cc => {
				// Clamp below 400 so the fractional power never sees a
				// negative base (which would yield NaN).
				const a = Math.min(Math.abs(cc), 400 - 1e-9);
				return Math.sign(cc) * constant * (a / (400 - a)) ** (1 / ADAPTED);
			});
		}

		// Fixed environment per SPECIFICATIONS.md:
		// dim surround, L_A = 20 cd/m^2 (20% of the 100 cd/m^2 display
		// white), adapting background Y_b = 20 cd/m^2, D65 white.
		const env = environment(WHITE_D65, 20, 20);

		/** Forward: XYZ (D65, relative) -> {J, C, h}. */
		function toCiecam16(xyz) {
			const xyz100 = xyz.map(v => v * 100);
			const rgbA = adapt(
				mulM3(CAT16, xyz100).map((v, i) => v * env.dRgb[i]),
				env.fl,
			);
			const a = rgbA[0] + (-12 * rgbA[1] + rgbA[2]) / 11;
			const b = (rgbA[0] + rgbA[1] - 2 * rgbA[2]) / 9;
			const hRad = Math.atan2(b, a);
			const et = 0.25 * (Math.cos(hRad + 2) + 3.8);
			const t =
				(5e4 / 13) *
				env.NC *
				env.ncb *
				zdiv(et * Math.hypot(a, b), rgbA[0] + rgbA[1] + 1.05 * rgbA[2] + 0.305);
			// t can go negative when the summed cone response dips below the
			// 0.305 offset floor for very dark out-of-gamut colors; clamp so
			// the fractional power stays real.
			const alpha = Math.max(t, 0) ** 0.9 * (1.64 - 0.29 ** env.n) ** 0.73;
			const A = env.nbb * (2 * rgbA[0] + rgbA[1] + 0.05 * rgbA[2]);
			// A can go negative for very dark, strongly out-of-gamut colors;
			// a negative base raised to a fractional power would be NaN, so
			// clamp the lightness response at zero.
			const Jroot = A > 0 ? (A / env.aW) ** (0.5 * env.c * env.z) : 0;
			const J = 100 * Jroot * Jroot;
			const C = alpha * Jroot;
			return { J, C, h: wrap360(deg(hRad)) };
		}

		/**
		 * Core inverse: {J, C, h} -> XYZ (D65, relative), or null when the
		 * point lies outside the CAM16 solid. The solid boundary is hit at
		 * low J with high chroma on hues where 11·cos h + 108·sin h < 0:
		 * there the denominator 23·p1 + t·(11·cos h + 108·sin h) reaches
		 * zero, and past it the cone responses leave the (−400, 400) range
		 * that the unadapt curve is defined on. Computing blindly through
		 * that region flips the hue (bright complement) or yields NaN.
		 */
		function fromCiecam16Core(J, C, h) {
			const hRad = rad(wrap360(h));
			const cosh = Math.cos(hRad);
			const sinh = Math.sin(hRad);
			const Jroot = Math.sqrt(J) * 0.1;
			const alpha = C / Jroot;
			const t = (alpha * (1.64 - 0.29 ** env.n) ** -0.73) ** (10 / 9);
			const et = 0.25 * (Math.cos(hRad + 2) + 3.8);
			const A = env.aW * Jroot ** (2 / env.c / env.z);
			const p1 = (5e4 / 13) * env.NC * env.ncb * et;
			const p2 = A / env.nbb;
			const den = 23 * p1 + t * (11 * cosh + 108 * sinh);
			if (!(den > 0)) return null;
			const r = 23 * (p2 + 0.305) * (t / den);
			const a = r * cosh;
			const b = r * sinh;
			const pre = mulM3(M1, [p2, a, b]).map(v => v / 1403);
			if (!pre.every(v => Number.isFinite(v) && Math.abs(v) < 400)) return null;
			const rgbc = unadapt(pre, env.fl);
			const xyz = mulM3(CAT16I, rgbc.map((v, i) => v * env.dRgbInv[i])).map(v => v / 100);
			return xyz.every(Number.isFinite) ? xyz : null;
		}

		/** True when (J, C, h) lies inside (or on) the CAM16 solid. */
		function inSolid(J, C, h) {
			if (C <= 0) return true; // achromatic axis is always representable
			return J > 0 && fromCiecam16Core(J, C, h) !== null;
		}

		/** Inverse: {J, C, h} -> XYZ (D65, relative). */
		function fromCiecam16(J, C, h) {
			if (J <= 0) return [0, 0, 0];
			const direct = fromCiecam16Core(J, C, h);
			if (direct) return direct;
			// Outside the CAM16 solid: project to the largest representable
			// chroma at this J and hue (C = 0 is always representable, so the
			// bisection below is well-founded).
			let lo = 0;
			let hi = 1;
			for (let i = 0; i < 48; i++) {
				const mid = (lo + hi) / 2;
				if (fromCiecam16Core(J, mid * C, h)) lo = mid;
				else hi = mid;
			}
			// Stop a hair inside the boundary: right at it the cone responses
			// approach ±400, the linear values diverge toward 1e15, and the
			// float round-trip becomes numerically unstable.
			return fromCiecam16Core(J, lo * C * (1 - 1e-3), h) || [0, 0, 0];
		}

		return { toCiecam16, fromCiecam16, inSolid };
	})();

	// Convenience wrappers over the canonical linear-sRGB state.
	const cam16FromLin = lin => CAM.toCiecam16(linRgbToXyz(lin));
	const linFromCam16 = (J, C, h) => xyzToLinRgb(CAM.fromCiecam16(J, C, h));

	// ------------------------------------------------------------------
	// Gamut tests and projection into the sRGB gamut
	// (SPECIFICATIONS.md §3: reduce chroma — keeping hue and lightness as
	// close to the typed values as the projection allows — until reproducible)
	// ------------------------------------------------------------------
	const GAMUT_EPS = 1e-4;
	function inSrgbGamut(lin) {
		return (
			lin[0] >= -GAMUT_EPS && lin[0] <= 1 + GAMUT_EPS &&
			lin[1] >= -GAMUT_EPS && lin[1] <= 1 + GAMUT_EPS &&
			lin[2] >= -GAMUT_EPS && lin[2] <= 1 + GAMUT_EPS
		);
	}
	const linToClipped = lin => lin.map(v => clamp(v, 0, 1));
	const outOfGamut = lin => !inSrgbGamut(lin);

	/**
	 * Project (L, C, h) — any LCh-family space with `linOf(L, C, h)` — into
	 * the sRGB gamut by scaling chroma down (hue and lightness preserved).
	 * Returns the projected [L, C, h].
	 */
	function projectLchToSrgb(linOf, L, C, h) {
		if (inSrgbGamut(linOf(L, C, h))) return [L, C, h];
		let lo = 0;
		let hi = 1;
		for (let i = 0; i < 48; i++) {
			const mid = (lo + hi) / 2;
			if (inSrgbGamut(linOf(L, mid * C, h))) lo = mid;
			else hi = mid;
		}
		return [L, lo * C, h];
	}

	// ------------------------------------------------------------------
	// CIEDE2000 (Sharma, Wu & Dalal 2005). Inputs: CIELAB arrays.
	// ------------------------------------------------------------------
	function deltaE2000(lab1, lab2) {
		const G7 = 25 ** 7;
		const d2r = Math.PI / 180;
		const r2d = 180 / Math.PI;
		const pow7 = x => {
			const x2 = x * x;
			return x2 * x2 * x2 * x;
		};

		const [L1, a1, b1] = lab1;
		const [L2, a2, b2] = lab2;
		let C1 = Math.hypot(a1, b1);
		let C2 = Math.hypot(a2, b2);
		if (C1 < 0) C1 = 0;
		if (C2 < 0) C2 = 0;

		const Cbar = (C1 + C2) / 2;
		const C7 = pow7(Cbar);
		const G = 0.5 * (1 - Math.sqrt(C7 / (C7 + G7)));

		const ap1 = (1 + G) * a1;
		const ap2 = (1 + G) * a2;
		const Cp1 = Math.hypot(ap1, b1);
		const Cp2 = Math.hypot(ap2, b2);

		let h1 = ap1 === 0 && b1 === 0 ? 0 : Math.atan2(b1, ap1);
		let h2 = ap2 === 0 && b2 === 0 ? 0 : Math.atan2(b2, ap2);
		if (h1 < 0) h1 += 2 * Math.PI;
		if (h2 < 0) h2 += 2 * Math.PI;
		h1 *= r2d;
		h2 *= r2d;

		const dL = L2 - L1;
		const dC = Cp2 - Cp1;

		let hdiff = h2 - h1;
		const hsum = h1 + h2;
		const habs = Math.abs(hdiff);
		let dh;
		if (Cp1 * Cp2 === 0) dh = 0;
		else if (habs <= 180) dh = hdiff;
		else if (hdiff > 180) dh = hdiff - 360;
		else dh = hdiff + 360;

		const dH = 2 * Math.sqrt(Cp2 * Cp1) * Math.sin((dh * d2r) / 2);

		const Lb = (L1 + L2) / 2;
		const Cb = (Cp1 + Cp2) / 2;
		const Cb7 = pow7(Cb);

		let hb;
		if (Cp1 * Cp2 === 0) hb = hsum;
		else if (habs <= 180) hb = hsum / 2;
		else if (hsum < 360) hb = (hsum + 360) / 2;
		else hb = (hsum - 360) / 2;

		const lsq = (Lb - 50) ** 2;
		const SL = 1 + (0.015 * lsq) / Math.sqrt(20 + lsq);
		const SC = 1 + 0.045 * Cb;
		let T = 1;
		T -= 0.17 * Math.cos((hb - 30) * d2r);
		T += 0.24 * Math.cos(2 * hb * d2r);
		T += 0.32 * Math.cos((3 * hb + 6) * d2r);
		T -= 0.2 * Math.cos((4 * hb - 63) * d2r);
		const SH = 1 + 0.015 * Cb * T;

		const dTheta = 30 * Math.exp(-(((hb - 275) / 25) ** 2));
		const RC = 2 * Math.sqrt(Cb7 / (Cb7 + G7));
		const RT = -Math.sin(2 * dTheta * d2r) * RC;

		let dE = (dL / SL) ** 2;
		dE += (dC / SC) ** 2;
		dE += (dH / SH) ** 2;
		dE += RT * (dC / SC) * (dH / SH);
		return Math.sqrt(Math.max(0, dE));
	}

	// Euclidean deltas in OKLAB and CIELAB (ΔE*ab).
	const deltaEAb = (lab1, lab2) =>
		Math.hypot(lab1[0] - lab2[0], lab1[1] - lab2[1], lab1[2] - lab2[2]);
	const deltaEOk = (ok1, ok2) =>
		Math.hypot(ok1[0] - ok2[0], ok1[1] - ok2[1], ok1[2] - ok2[2]);

	// ------------------------------------------------------------------
	// Hex helpers
	// ------------------------------------------------------------------
	function linToHex(lin) {
		const q = linToGamma(lin).map(v =>
			Math.round(clamp(v, 0, 1) * 255).toString(16).toUpperCase().padStart(2, "0"),
		);
		return "#" + q.join("");
	}
	function hexToLin(hex) {
		let s = hex.trim().replace(/^#/, "");
		if (/^[0-9a-f]{3}$/i.test(s)) s = s.split("").map(c => c + c).join("");
		if (!/^[0-9a-f]{6}$/i.test(s)) return null;
		const q = [0, 2, 4].map(i => parseInt(s.slice(i, i + 2), 16) / 255);
		return gammaToLin(q);
	}

	// ------------------------------------------------------------------
	// Public API
	// ------------------------------------------------------------------
	return {
		clamp,
		wrap360,
		// sRGB
		linToGamma,
		gammaToLin,
		linRgbToXyz,
		xyzToLinRgb,
		// sRGB <-> CIELAB / LCh
		labFromLin,
		linFromLab,
		labToLch,
		lchToLab,
		WHITE_D65,
		// OKLAB
		oklabFromLin,
		linFromOklab,
		oklabToLch,
		lchToOklab,
		// HSV / HSL / HSI (gamma-encoded sRGB domain)
		rgbToHsv,
		hsvToRgb,
		rgbToHsl,
		hslToRgb,
		rgbToHsi,
		hsiToRgb,
		// CIECAM16
		cam16FromLin,
		linFromCam16,
		cam16InSolid: (J, C, h) => CAM.inSolid(J, C, h),
		// Gamut
		inSrgbGamut,
		outOfGamut,
		linToClipped,
		projectLchToSrgb,
		// Differences
		deltaE2000,
		deltaEAb,
		deltaEOk,
		// Hex
		linToHex,
		hexToLin,
	};
})();

if (typeof module !== "undefined" && module.exports) module.exports = CS;