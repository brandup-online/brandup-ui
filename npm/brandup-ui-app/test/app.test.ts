import { DOM } from "@brandup/ui";
import { Application } from "../source/app";
import { ApplicationModel } from "../source/types";
import { ApplicationBuilder } from "../source/builder";
import { ContextData, Middleware, MiddlewareNext, NavigateContext, StartContext } from "../source/middlewares/base";

const setLocation = (url: string) => {
	window.location.href = url;
	expect(window.location.href).toEqual(url);
};

it("Application.run success", async () => {
	setLocation("http://localhost/");

	const builder = new ApplicationBuilder<TestAppModel>({ userId: "user" });
	builder.useMiddleware(() => new TestMiddleware());
	const app = builder.build({ basePath: "/" });

	const appEleme = DOM.tag("div");
	const startData: TestStartContextData = { test: "value" };
	const startContext = await app.run<TestStartContextData>(startData, appEleme);

	// check start context
	expect(startContext.app).toEqual(app);
	expect(startContext.data).toEqual(startData);
	expect(startContext.data.test).toEqual("value");
	expect(startContext.data.startBefore).toEqual(true);
	expect(startContext.data.startAfter).toEqual(true);
	expect(startContext.data.loadedBefore).toEqual(true);
	expect(startContext.data.loadedAfter).toEqual(true);
	expect(startContext.data.navContext).not.toBeNull();
	expect(startContext.data.navContext?.source).toEqual("first");

	// check app
	expect(app.abort.aborted).toBeFalsy();
	expect(app.current).toBeDefined();
	expect(app.current?.index).toEqual(1);
	expect(app.current?.source).toEqual("first");
	expect(app.current?.current).toBeUndefined();
	expect(app.current?.parent).toBeUndefined();
	expect(app.current?.overided).toBeFalsy();
	expect(app.current?.url).toEqual("http://localhost/");
	expect(app.current?.origin).toEqual("http://localhost");
	expect(app.current?.basePath).toEqual("");
	expect(app.current?.path).toEqual("/");
	expect(app.current?.query.size).toEqual(0);
	expect(app.current?.pathAndQuery).toEqual("/");
	expect(app.current?.hash).toBeNull();
	expect(app.current?.replace).toBeFalsy();
	expect(app.current?.external).toBeFalsy();
	expect(app.env.basePath).toEqual("");
	expect(app.model.userId).toEqual("user");
});

it("Application.run success with base path", async () => {
	setLocation("http://localhost/account");

	const builder = new ApplicationBuilder<TestAppModel>({ userId: "user" });
	builder.useMiddleware(() => new TestMiddleware());
	const app = builder.build({ basePath: "/account" });

	const appEleme = DOM.tag("div");
	const startData: TestStartContextData = { test: "value" };
	const startContext = await app.run<TestStartContextData>(startData, appEleme);

	// check start context
	expect(startContext.app).toEqual(app);
	expect(startContext.data).toEqual(startData);
	expect(startContext.data.test).toEqual("value");
	expect(startContext.data.startBefore).toEqual(true);
	expect(startContext.data.startAfter).toEqual(true);
	expect(startContext.data.loadedBefore).toEqual(true);
	expect(startContext.data.loadedAfter).toEqual(true);
	expect(startContext.data.navContext).not.toBeNull();
	expect(startContext.data.navContext?.source).toEqual("first");

	// check app
	expect(app.abort.aborted).toBeFalsy();
	expect(app.current).toBeDefined();
	expect(app.current?.index).toEqual(1);
	expect(app.current?.source).toEqual("first");
	expect(app.current?.current).toBeUndefined();
	expect(app.current?.parent).toBeUndefined();
	expect(app.current?.overided).toBeFalsy();
	expect(app.current?.url).toEqual("http://localhost/account");
	expect(app.current?.origin).toEqual("http://localhost");
	expect(app.current?.basePath).toEqual("/account");
	expect(app.current?.path).toEqual("/");
	expect(app.current?.query.size).toEqual(0);
	expect(app.current?.pathAndQuery).toEqual("/account");
	expect(app.current?.hash).toBeNull();
	expect(app.current?.replace).toBeFalsy();
	expect(app.current?.external).toBeFalsy();
	expect(app.env.basePath).toEqual("/account");
	expect(app.model.userId).toEqual("user");
});

it("Application.run redirect in first nav", async () => {
	setLocation("http://localhost/");

	const builder = new ApplicationBuilder<TestAppModel>({ userId: "user" });
	builder.useMiddleware(() => <Middleware>{
		name: "test",
		navigate: async (context: NavigateContext, next) => {
			await next();

			if (context.path === "/")
				await context.redirect("/about");
		}
	});
	const app = builder.build({ basePath: '' });

	const appEleme = DOM.tag("div");
	await app.run({}, appEleme);

	expect(app.abort.aborted).toBeFalsy();
	expect(app.current).toBeDefined();
	expect(app.current?.index).toEqual(2);
	expect(app.current?.source).toEqual("nav");
	expect(app.current?.current).toBeUndefined();
	expect(app.current?.parent).toBeDefined();
	expect(app.current?.parent?.source).toEqual("first");
	expect(app.current?.parent?.url).toEqual("http://localhost/");
	expect(app.current?.parent?.overided).toBeTruthy();
	expect(app.current?.parent?.abort.aborted).toBeTruthy();
	expect(app.current?.overided).toBeFalsy();
	expect(app.current?.url).toEqual("http://localhost/about");
	expect(app.current?.origin).toEqual("http://localhost");
	expect(app.current?.pathAndQuery).toEqual("/about");
	expect(app.current?.basePath).toEqual("");
	expect(app.current?.path).toEqual("/about");
	expect(app.current?.query.size).toEqual(0);
	expect(app.current?.hash).toBeNull();
	expect(app.current?.replace).toBeFalsy();
	expect(app.current?.external).toBeFalsy();
});

it("Application.run error in first nav", async () => {
	setLocation("http://localhost/");

	const builder = new ApplicationBuilder<TestAppModel>({ userId: "user" });
	builder.useMiddleware(() => <Middleware>{
		name: "test",
		navigate: async (_context: NavigateContext, next) => {
			await next();

			throw new Error("nav error");
		}
	});
	const app = builder.build({ basePath: "/" });

	const appEleme = DOM.tag("div");
	await expect(() => app.run({}, appEleme)).rejects.toThrow("nav error");

	expect(app.abort.aborted).toEqual(false);
});

it("Application.nav success", async () => {
	setLocation("http://localhost/");

	const builder = new ApplicationBuilder({});
	builder.useMiddleware(() => new TestMiddleware());
	const app = builder.build({ basePath: "/" });

	const appEleme = DOM.tag("div");
	await app.run({}, appEleme);

	let navContext = await app.nav("/about");
	expect(navContext.source).toEqual("nav");
	expect(navContext.url).toEqual("http://localhost/about");
	expect(navContext.origin).toEqual("http://localhost");
	expect(navContext.pathAndQuery).toEqual("/about");
	expect(app.current?.basePath).toEqual("");
	expect(navContext.path).toEqual("/about");
	expect(navContext.query.size).toEqual(0);
	expect(navContext.hash).toBeNull();
	expect(navContext.replace).toEqual(false);
	expect(navContext.external).toEqual(false);

	// nav with data
	navContext = await app.nav({ url: "/company", data: { test: "value" } });
	expect(navContext.path).toEqual("/company");
	expect(navContext.data.test).toEqual("value");

	// nav with extend query
	navContext = await app.nav({ url: "/company", query: { test: "value" } });
	expect(navContext.pathAndQuery).toEqual("/company?test=value");
	expect(navContext.query.get("test")).toEqual("value");

	// overide exist query param in url
	navContext = await app.nav({ url: "/company?test=value2", query: { test: "value" } });
	expect(navContext.pathAndQuery).toEqual("/company?test=value");
	expect(navContext.query.get("test")).toEqual("value");
});

it("Application.nav redirect with nav", async () => {
	setLocation("http://localhost/");

	const builder = new ApplicationBuilder({});
	builder.useMiddleware(() => <Middleware>{
		name: "test",
		navigate: async (context: NavigateContext, next) => {
			await next();

			if (context.path === "/about")
				await context.app.nav("/company");
		}
	});
	const app = builder.build({ basePath: "/" });

	const appEleme = DOM.tag("div");
	await app.run({}, appEleme);

	const navContext = await app.nav("/about");
	expect(navContext.overided).toBeTruthy();
	expect(navContext.basePath).toEqual("");
	expect(navContext.path).toEqual("/about");
});

it("Application.nav redirect", async () => {
	setLocation("http://localhost/");

	const builder = new ApplicationBuilder({});
	builder.useMiddleware(() => <Middleware>{
		name: "test",
		navigate: async (context: NavigateContext, next) => {
			await next();

			if (context.path === "/about")
				await context.redirect("/company");
		}
	});
	const app = builder.build({ basePath: "/" });

	const appEleme = DOM.tag("div");
	await app.run({}, appEleme);

	const navContext = await app.nav("/about");
	expect(navContext.overided).toBeFalsy();
	expect(navContext.basePath).toEqual("");
	expect(navContext.path).toEqual("/company");
	expect(navContext.parent?.overided).toBeTruthy();
	expect(navContext.parent?.path).toEqual("/about");
	//await expect(app.nav("/about")).rejects.toEqual(NAV_OVERIDE_ERROR);
});

it("Submit overriding an in-flight navigation resolves it to the submit", async () => {
	setLocation("http://localhost/");

	let release!: () => void;
	const gate = new Promise<void>(r => release = r);

	const builder = new ApplicationBuilder({});
	builder.useMiddleware(() => <Middleware>{
		name: "test",
		navigate: async (context: NavigateContext, next) => {
			if (context.path === "/hang") {
				await gate; // keep this navigation in flight
				context.abort.throwIfAborted(); // observe override after async work
			}
			await next();
		},
		submit: async (_context, next) => {
			await next();
		}
	});
	const app = builder.build({ basePath: "/" });

	const appElem = DOM.tag("div");
	document.body.appendChild(appElem);
	await app.run({}, appElem);

	// navigation that hangs inside the middleware (still executing)
	const navPromise = app.nav("/hang");

	// a POST submit overrides the in-flight navigation (private entry point)
	const form = DOM.tag("form", { class: "appform", method: "post", action: "/save" }) as HTMLFormElement;
	appElem.appendChild(form);
	await (app as any).__onSubmit({ form });

	// let the overridden navigation resume and hit NAV_OVERIDE_ERROR
	release();

	const navContext = await navPromise;
	expect(navContext.source).toEqual("submit");
	expect(navContext.action).toEqual("submit");

	await app.destroy();
	appElem.remove();
});

it("popstate listener is removed on destroy", async () => {
	setLocation("http://localhost/");

	const builder = new ApplicationBuilder({});
	const app = builder.build({ basePath: "/" });

	const appElem = DOM.tag("div");
	document.body.appendChild(appElem);
	await app.run({}, appElem);

	const navSpy = jest.spyOn(app, "nav").mockResolvedValue({} as any);

	// listener is active while running
	window.dispatchEvent(new PopStateEvent("popstate", { state: { x: 1 } }));
	expect(navSpy).toHaveBeenCalledTimes(1);

	await app.destroy();
	navSpy.mockClear();

	// listener must be detached after destroy
	window.dispatchEvent(new PopStateEvent("popstate", { state: { x: 2 } }));
	expect(navSpy).not.toHaveBeenCalled();

	appElem.remove();
});

// node's global FormData (undici) constructor does not accept a <form>; the
// browser one does. Shim it so the GET-submit path can read form fields.
class FormElementData extends FormData {
	constructor(form?: HTMLFormElement) {
		super();
		form?.querySelectorAll("input").forEach((input) => {
			if (input.name)
				this.append(input.name, input.value);
		});
	}
}

it("GET submit merges form fields with options query", async () => {
	setLocation("http://localhost/");

	const builder = new ApplicationBuilder({});
	const app = builder.build({ basePath: "/" });

	const appElem = DOM.tag("div");
	document.body.appendChild(appElem);
	await app.run({}, appElem);

	const form = DOM.tag("form", { class: "appform", method: "get", action: "/search" }) as HTMLFormElement;
	form.appendChild(DOM.tag("input", { name: "a", value: "1" }));
	appElem.appendChild(form);

	const OriginalFormData = global.FormData;
	(global as any).FormData = FormElementData;
	try {
		await (app as any).__onSubmit({ form, query: { b: "2" } });
	}
	finally {
		(global as any).FormData = OriginalFormData;
	}

	expect(app.current?.path).toEqual("/search");
	expect(app.current?.query.get("a")).toEqual("1");
	expect(app.current?.query.get("b")).toEqual("2");

	await app.destroy();
	appElem.remove();
});

it("submit on an already-submitting form does not leave the button in loading state", async () => {
	setLocation("http://localhost/");

	const builder = new ApplicationBuilder({});
	const app = builder.build({ basePath: "/" });

	const appElem = DOM.tag("div");
	document.body.appendChild(appElem);
	await app.run({}, appElem);

	const form = DOM.tag("form", { class: "appform", method: "post", action: "/save" }) as HTMLFormElement;
	form.classList.add("loading"); // simulate an in-flight submit
	const button = DOM.tag("button", { type: "submit" }) as HTMLButtonElement;
	form.appendChild(button);
	appElem.appendChild(form);

	await expect((app as any).__onSubmit({ form, button })).rejects.toThrow("Form already submitting");
	// the guard must run before any loading class is applied to the button
	expect(button.classList.contains("loading")).toBe(false);

	await app.destroy();
	appElem.remove();
});

it("startup loading is cleared even if onStared throws (first navigation runs first)", async () => {
	setLocation("http://localhost/");

	class BoomApp extends Application {
		protected override onStared(): Promise<void> { return Promise.reject(new Error("stared boom")); }
	}

	const builder = new ApplicationBuilder({});
	builder.useApp(BoomApp);
	const app = builder.build({ basePath: "/" });

	const appElem = DOM.tag("div");
	document.body.appendChild(appElem);

	await expect(app.run({}, appElem)).rejects.toThrow("stared boom");

	// the first navigation (and its state middleware) must have closed the startup
	// loading before onStared threw — otherwise the app stays stuck "loading"
	expect(appElem.classList.contains("bp-state-loading")).toBe(false);
	expect(appElem.classList.contains("bp-state-loaded")).toBe(true);

	await app.destroy().catch(() => { });
	appElem.remove();
});

// Safari < 17.4 has no AbortSignal.any: without the polyfill the first navigation threw
// before the state middleware ran, and the app stayed "loading" for good.
it("runs in a runtime without AbortSignal.any", async () => {
	setLocation("http://localhost/");

	const native = AbortSignal.any;
	delete (AbortSignal as { any?: unknown }).any;

	try {
		let Builder!: typeof ApplicationBuilder;
		jest.isolateModules(() => { Builder = require("../source/builder").ApplicationBuilder; });

		const app = new Builder({}).build({ basePath: "/" });
		const appElem = DOM.tag("div");
		document.body.appendChild(appElem);

		await app.run({}, appElem);

		expect(appElem.classList.contains("bp-state-loading")).toBe(false);
		expect(appElem.classList.contains("bp-state-loaded")).toBe(true);

		await app.destroy().catch(() => { });
		appElem.remove();
	}
	finally {
		AbortSignal.any = native;
	}
});

interface TestAppModel extends ApplicationModel {
	userId: string;
}

interface TestStartContextData extends ContextData {
	test: string;
	startBefore?: boolean;
	startAfter?: boolean;
	loadedBefore?: boolean;
	loadedAfter?: boolean;
	navContext?: NavigateContext<Application<TestAppModel>, TestStartContextData>;
}

class TestMiddleware implements Middleware {
	name = "test";

	async start(context: StartContext<Application<TestAppModel>, TestStartContextData>, next: MiddlewareNext) {
		context.data.startBefore = true;

		await next();

		context.data.startAfter = true;
	}

	async loaded(context: StartContext<Application<TestAppModel>, TestStartContextData>, next: MiddlewareNext) {
		context.data.loadedBefore = true;

		await next();

		context.data.loadedAfter = true;
	}

	async navigate(context: NavigateContext<Application<TestAppModel>, TestStartContextData>, next: MiddlewareNext) {
		await next();

		context.data.navContext = context;
	}
}