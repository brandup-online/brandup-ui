import { ApplicationBuilder, NAVIGATION_ERROR_EVENT, NavigationErrorDetail } from "../source";

async function setup() {
	const root = document.createElement("div");
	root.innerHTML = '<form class="appform" method="post"><input required></form>';
	const form = root.querySelector("form")!;
	const failure = new Error("offline");
	const errors: NavigationErrorDetail[] = [];
	root.addEventListener(NAVIGATION_ERROR_EVENT, e => errors.push(e.detail));
	const app = new ApplicationBuilder({}).useMiddleware(() => ({
		name: "fail",
		async submit() { throw failure; },
		async navigate(context, next) {
			if ("source" in context && context.source !== "first")
				throw failure;
			await next();
		}
	})).build({ basePath: "/" });
	await app.run({}, root);
	return { app, form, errors, failure };
}

it("reports an unexpected navigation failure once without consuming it", async () => {
	const { app, errors, failure } = await setup();
	await expect(app.nav("/next")).rejects.toBe(failure);
	expect(errors).toEqual([{ source: "nav", reason: failure }]);
	const signal = new AbortController();
	signal.abort(new Error("stopped"));
	await expect(app.nav({ url: "/cancel", abort: signal.signal })).rejects.toThrow("stopped");
	expect(errors).toHaveLength(1);
	await app.destroy();
});

it("does not report an overridden navigation twice when its redirect fails", async () => {
	const root = document.createElement("div");
	const errors: NavigationErrorDetail[] = [];
	root.addEventListener(NAVIGATION_ERROR_EVENT, e => errors.push(e.detail));
	const failure = new Error("redirect failed");
	const app = new ApplicationBuilder({}).useMiddleware(() => ({
		name: "redirect",
		async navigate(context, next) {
			if ("path" in context && context.path === "/next")
				throw failure;
			await next();
		},
		async submit() { await app.nav("/next"); }
	})).build({ basePath: "/" });
	await app.run({}, root);
	root.innerHTML = '<form class="appform" method="post"></form>';
	root.querySelector("form")!.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
	await new Promise(resolve => setTimeout(resolve, 0));
	expect(errors).toEqual([{ source: "nav", reason: failure }]);
	await app.destroy();
});

it("reports a malformed redirect only once when its rejection reaches the original navigation", async () => {
	const root = document.createElement("div");
	const errors: NavigationErrorDetail[] = [];
	root.addEventListener(NAVIGATION_ERROR_EVENT, e => errors.push(e.detail));
	const app = new ApplicationBuilder({}).useMiddleware(() => ({
		name: "redirect",
		async navigate(context, next) {
			if ("path" in context && context.path === "/start")
				await app.nav("https://[");
			await next();
		}
	})).build({ basePath: "/" });
	await app.run({}, root);
	const reason = await app.nav("/start").catch(error => error);
	expect(reason.name).toBe("TypeError");
	expect(errors).toEqual([{ source: "nav", reason }]);
	await app.destroy();
});

it("reports one failed submit, skipping validation and concurrent attempts, and allows retry", async () => {
	const { app, form, errors, failure } = await setup();
	const submit = () => form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
	submit();
	form.querySelector("input")!.value = "ok";
	submit();
	submit();
	await new Promise(resolve => setTimeout(resolve, 0));
	expect(errors).toEqual([{ source: "submit", reason: failure, form }]);
	submit();
	await new Promise(resolve => setTimeout(resolve, 0));
	expect(errors).toHaveLength(2);
	await app.destroy();
});

it("reports an invalid navigation URL even when no middleware can start", async () => {
	const { app, errors } = await setup();
	const reason = await app.nav("https://[").catch(error => error);
	expect(reason.name).toBe("TypeError");
	expect(errors).toEqual([{ source: "nav", reason }]);
	await app.destroy();
});

it("clears loading after a preparation failure and reports the button on the next attempt", async () => {
	const { app, form, errors, failure } = await setup();
	const button = document.createElement("button");
	form.appendChild(button);
	form.querySelector("input")!.value = "ok";
	const submit = () => form.dispatchEvent(new SubmitEvent("submit", { submitter: button, bubbles: true, cancelable: true }));
	// A control named method can shadow the form property in a browser.
	Object.defineProperty(form, "method", { value: document.createElement("input"), configurable: true });
	submit();
	await new Promise(resolve => setTimeout(resolve, 0));
	expect(form.classList.contains("loading")).toBe(false);
	expect(button.classList.contains("loading")).toBe(false);
	expect(errors).toEqual([{ source: "submit", reason: expect.any(TypeError), form, submitter: button }]);
	Reflect.deleteProperty(form, "method");
	submit();
	await new Promise(resolve => setTimeout(resolve, 0));
	expect(errors).toHaveLength(2);
	expect(errors[1]).toEqual({ source: "submit", reason: failure, form, submitter: button });
	await app.destroy();
});

// jsdom's FormData cannot read a form element (jsdom#1724 swaps in Node's), so GET forms need a stand-in.
class FormElementData extends FormData {
	constructor(form?: HTMLFormElement) {
		super();
		form?.querySelectorAll("input").forEach(input => { if (input.name) this.append(input.name, input.value); });
	}
}

async function setupForm(html: string, fail: { navigate?: boolean, submit?: (form: HTMLFormElement) => void } = {}) {
	const root = document.createElement("div");
	document.body.appendChild(root);
	root.innerHTML = html;
	const form = root.querySelector("form")!;
	const failure = new Error("offline");
	const events: Array<{ detail: NavigationErrorDetail, target: EventTarget | null }> = [];
	root.addEventListener(NAVIGATION_ERROR_EVENT, e => events.push({ detail: e.detail, target: e.target }));
	const app = new ApplicationBuilder({}).useMiddleware(() => ({
		name: "fail",
		async submit(context) {
			fail.submit?.(context.form);
			throw failure;
		},
		async navigate(context, next) {
			if (fail.navigate && context.source !== "first")
				throw failure;
			await next();
		}
	})).build({ basePath: "/" });
	await app.run({}, root);
	const submit = (submitter?: HTMLButtonElement) =>
		form.dispatchEvent(new SubmitEvent("submit", { submitter: submitter ?? null, bubbles: true, cancelable: true }));
	const settle = () => new Promise(resolve => setTimeout(resolve, 0));
	const destroy = async () => { await app.destroy(); root.remove(); };
	return { app, root, form, failure, events, submit, settle, destroy };
}

// A form sent with Enter or form.requestSubmit() has no button, and the form is all that tells it apart.
it("reports the form of a failed submit, from the form itself, even without a button", async () => {
	const { form, failure, events, submit, settle, destroy } = await setupForm('<form class="appform" method="post"></form>');
	submit();
	await settle();
	expect(events).toEqual([{ detail: { source: "submit", reason: failure, form }, target: form }]);
	await destroy();
});

it("lets a form listen for its own failure without knowing the application root", async () => {
	const { form, failure, submit, settle, destroy } = await setupForm('<form class="appform" method="post"></form>');
	const own: unknown[] = [];
	form.addEventListener(NAVIGATION_ERROR_EVENT, e => own.push(e.detail.reason));
	submit();
	await settle();
	expect(own).toEqual([failure]);
	await destroy();
});

it("reports from the application root once the form has left it", async () => {
	const { root, form, failure, events, submit, settle, destroy } = await setupForm(
		'<form class="appform" method="post"></form>', { submit: f => f.remove() });
	submit();
	await settle();
	expect(events).toEqual([{ detail: { source: "submit", reason: failure, form }, target: root }]);
	await destroy();
});

// A GET form is sent as a navigation, but the user submitted a form: the failure must say so,
// the same way a failure while preparing that navigation does.
it("reports a failed GET form as a submit with its form and button", async () => {
	const OriginalFormData = global.FormData;
	(global as any).FormData = FormElementData;
	try {
		const { form, failure, events, submit, settle, destroy } = await setupForm(
			'<form class="appform" method="get" action="/search"><input name="q" value="x"><button>go</button></form>', { navigate: true });
		const button = form.querySelector("button")!;
		submit(button);
		await settle();
		expect(events).toEqual([{ detail: { source: "submit", reason: failure, form, submitter: button }, target: form }]);
		expect(button.classList.contains("loading")).toBe(false);
		await destroy();
	}
	finally {
		(global as any).FormData = OriginalFormData;
	}
});

it("still reports a plain navigation as nav, from the root and without a form", async () => {
	const { app, root, failure, events, destroy } = await setupForm('<form class="appform" method="post"></form>', { navigate: true });
	await expect(app.nav("/next")).rejects.toBe(failure);
	expect(events).toEqual([{ detail: { source: "nav", reason: failure }, target: root }]);
	await destroy();
});

// The log names the kind of failure for debugging, but never its message: that may carry private data.
it("logs the kind of failure without its message", async () => {
	const spy = jest.spyOn(console, "error").mockImplementation(() => { });
	try {
		const { submit, settle, destroy } = await setupForm('<form class="appform" method="post"></form>');
		submit();
		await settle();
		const logged = spy.mock.calls.map(args => args.join(" "));
		expect(logged).toContain("submit error (Error)");
		expect(logged.some(line => line.includes("offline"))).toBe(false);
		await destroy();
	}
	finally {
		spy.mockRestore();
	}
});
