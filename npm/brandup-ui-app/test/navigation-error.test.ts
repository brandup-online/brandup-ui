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
	expect(errors).toEqual([{ source: "submit", reason: failure }]);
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
	expect(errors).toEqual([{ source: "submit", reason: expect.any(TypeError), submitter: button }]);
	Reflect.deleteProperty(form, "method");
	submit();
	await new Promise(resolve => setTimeout(resolve, 0));
	expect(errors).toHaveLength(2);
	expect(errors[1]).toEqual({ source: "submit", reason: failure, submitter: button });
	await app.destroy();
});
