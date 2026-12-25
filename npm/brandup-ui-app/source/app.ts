// Navigation combines its abort signals with AbortSignal.any (Safari 17.4+). Imported here,
// not in the index: with "sideEffects": false a bundler may skip a re-export-only index.
import "@brandup/ui-helpers/polyfill";
import { UIElement, initUICommands } from "@brandup/ui";
import { EnvironmentModel, ApplicationModel, QueryParams } from "./types";
import { Middleware, StartContext, StopContext, NavigateContext, SubmitContext, VisibilityContext, ContextData, SubmitOptions, NavigateOptions, NavigateAction, NavigateSource } from "./middlewares/base";
import { MiddlewareInvoker } from "./middlewares/invoker";
import { Page } from "./page";
import { enableNavExtensions } from "./ext";
import StateMiddleware from "./middlewares/state";
import HyperLinkMiddleware from "./middlewares/hyperlink";
import urlHelper, { ParsedUrl } from "./helpers/url";
import CONSTANTS from "./constants";
import { Guid } from "@brandup/ui-helpers";

/** Type name of the base {@link Application} class. */
export const APP_TYPENAME = "brandup-ui-app";
/** Reason value thrown when a navigation is overridden (e.g. by a redirect). */
export const NAV_OVERIDE_ERROR = "NavigationOveride";

/**
 * Dispatched once per failed navigation or form submission. A form submission dispatches it
 * from the form while the form is inside the application root; anything else, from the root.
 * It bubbles, so a listener on the root sees every failure.
 */
export const NAVIGATION_ERROR_EVENT = "brandup:navigationerror";

export interface NavigationErrorDetail {
	/** `submit` for any form submission, GET forms included, although those run as a navigation. */
	readonly source: NavigateSource;
	/** Original rejection. May contain private data; never serialize blindly. */
	readonly reason: unknown;
	/** The submitted form; set for every form submission, with or without a button. */
	readonly form?: HTMLFormElement;
	/** The button that initiated a form submission, when available. */
	readonly submitter?: HTMLButtonElement;
}

/** Who a failure is reported for: a navigation, or the form submission that started it. */
interface FailureOrigin {
	readonly source: NavigateSource;
	readonly form?: HTMLFormElement;
	readonly submitter?: HTMLButtonElement;
}

/**
 * Carries the submission of a GET form through the public `nav()`, so that an override of it
 * still runs. An override that rebuilds the options drops it, and the failure reads as `nav`.
 */
const SUBMIT_ORIGIN = Symbol("submitOrigin");

type OriginOptions = { [SUBMIT_ORIGIN]?: FailureOrigin };

const reasonKind = (reason: unknown) => reason instanceof Error ? reason.name : typeof reason;

declare global {
	interface GlobalEventHandlersEventMap {
		[NAVIGATION_ERROR_EVENT]: CustomEvent<NavigationErrorDetail>;
	}
}

/**
 * Base application class.
 */
export class Application<TModel extends ApplicationModel = ApplicationModel> extends UIElement {
	/** Application environment. */
	readonly env: EnvironmentModel;
	/** Application model. */
	readonly model: TModel;
	/** Application middleware invoker. */
	readonly invoker: MiddlewareInvoker;
	private __abort: AbortController;
	private __isInited?: boolean;
	private __isRuned?: boolean;
	private __middlewares: { [key: string]: Middleware } = {};
	private __globalSubmit?: (e: SubmitEvent) => void;
	private __globalInvalid?: (e: Event) => void;
	private __globalChange?: (e: Event) => void;
	private __onPopStateHandler?: (e: PopStateEvent) => void;
	// Kept for detaching: by destroy time the globals may be gone (a test teardown drops them first),
	// and reaching for `document` or `window` there would throw out of the cleanup itself.
	private __documentTarget?: Document;
	private __windowTarget?: Window;
	private __visibilityListeners?: Array<() => void>; // detachers for visibility events
	private __lastVisible?: boolean; // last dispatched visibility state (for deduplication)
	private __execNav?: ExecuteNav<this, ContextData>; // current navigation invoking
	private __lastNav?: ExecuteNav<this, ContextData>; // last success navigation
	private __page: Page | null = null; // current page, owned by the page-rendering middleware

	/**
	 * @param env Application environment.
	 * @param model Application model.
	 */
	constructor(env: EnvironmentModel, model: TModel, ..._args: any[]) {
		super();

		this.env = env;
		this.model = model;

		const core: Middleware = { name: "app-root" };
		this.invoker = new MiddlewareInvoker(core);
		this.__abort = new AbortController();
	}

	/** Type name of the application. */
	get typeName(): string { return APP_TYPENAME; }
	/** Current navigation context. */
	get current(): NavigateContext<this> | undefined { return this.__lastNav?.context; }
	/** Application destroy signal. */
	get abort(): AbortSignal { return this.__abort.signal; }
	/** Current page, set by the page-rendering middleware. `null` before the first page or after destroy. */
	get page(): Page | null { return this.__page; }

	/**
	 * Set the current page. Intended for the page-rendering middleware; the application only
	 * holds the reference and never renders or destroys the page itself.
	 * @param page The new current page, or `null` to clear it.
	 */
	setPage(page: Page | null) { this.__page = page; }

	/** @internal */
	initialize(middlewares: Middleware[]) {
		if (this.__isInited)
			throw new Error('Application already initialized.');
		this.__isInited = true;

		this.onInitialize();

		middlewares.forEach(middleware => {
			const name = middleware.name;

			if (this.__middlewares.hasOwnProperty(name))
				throw new Error(`Middleware "${name}" already registered.`);

			this.__middlewares[name] = middleware;

			this.invoker.next(middleware);
		});
	}

	/**
	 * Initialize application instance. Override to register additional middlewares.
	 * Registers the built-in state and hyperlink middlewares by default.
	 */
	protected onInitialize() {
		this.invoker.next(StateMiddleware());
		this.invoker.next(HyperLinkMiddleware());
	}

	/**
	 * Called at the beginning of application run, before middlewares start.
	 * Override to perform async setup work.
	 * @returns Promise resolved when starting work is complete.
	 */
	protected onStarting(): Promise<void> { return Promise.resolve(); }

	/**
	 * Called after the application has fully started.
	 * Override to perform async work after start.
	 * @returns Promise resolved when post-start work is complete.
	 */
	protected onStared(): Promise<void> { return Promise.resolve(); }

	/**
	 * Get registered middleware by its unique name.
	 * @param name Unique name of middleware.
	 * @returns Middleware instance.
	 */
	middleware<T extends Middleware>(name: string): T {
		this.__abort.signal.throwIfAborted();

		const middleware: any = this.__middlewares[name];
		if (!middleware)
			throw new Error(`Middleware ${name} is not registered.`);

		return <T>middleware;
	}

	/**
	 * Run application.
	 * @param contextData Run context data.
	 * @param element HTMLElement of application. Default is document.body.
	 * @returns Promise of runned result.
	 */
	async run<TData extends ContextData>(contextData?: TData | null, element?: HTMLElement): Promise<StartContext<this, TData>> {
		if (this.__abort.signal.aborted)
			throw new Error('Application is destroyed.');

		if (this.__isRuned)
			throw new Error('Application already run.');
		this.__isRuned = true;

		if (!contextData)
			contextData = <TData>{};

		// register the global command click handler and the nav HTMLElement helpers
		// (both opt-in now; no-op if already enabled or no DOM)
		initUICommands();
		enableNavExtensions();

		element = element || document.body;
		this.setElement(element);

		const context: StartContext<this, TData> = {
			abort: this.__abort.signal,
			app: this,
			data: contextData
		};

		try {
			await this.onStarting();

			await this.invoker.invoke("start", context);
			console.info("app start success");

			this.__abort.signal.throwIfAborted();

			await this.invoker.invoke("loaded", context);
			console.info("app load success");

			this.__abort.signal.throwIfAborted();

			const windowTarget = this.__windowTarget = window;
			windowTarget.addEventListener("popstate", this.__onPopStateHandler = (e: PopStateEvent) => this.__onPopState(context, e));

			element.addEventListener("submit", this.__globalSubmit = (e: SubmitEvent) => {
				const form = e.target as HTMLFormElement;
				if (!form.classList.contains(CONSTANTS.FormClassName))
					return;

				e.preventDefault();

				this.__onSubmit({ form, button: e.submitter instanceof HTMLButtonElement ? <HTMLButtonElement>e.submitter : null })
					.catch(() => { });
			}, false);

			// Constraint validation is shown by class, not by the browser bubble: the native one is
			// tied to the field position and survives navigation badly. `invalid` does not bubble,
			// hence the capture phase. The mark is dropped as soon as the field changes, and on every
			// submit (see __clearValidity) -- otherwise a rejected attempt keeps painting fields red
			// while the next one is already on its way.
			const documentTarget = this.__documentTarget = document;

			documentTarget.addEventListener("invalid", this.__globalInvalid = (e: Event) => {
				e.preventDefault();

				const elem = e.target as HTMLElement;
				elem.classList.add(CONSTANTS.InvalidElementClass);

				if (elem.hasAttribute("required"))
					elem.classList.add(CONSTANTS.InvalidRequiredElementClass);
			}, true);

			documentTarget.addEventListener("change", this.__globalChange = (e: Event) => {
				const elem = e.target as HTMLElement;
				elem.classList.remove(CONSTANTS.InvalidElementClass, CONSTANTS.InvalidRequiredElementClass);
			}, false);

			// Browser page visibility: visibilitychange covers tab switch / minimize, while
			// pagehide/pageshow add bfcache enter/restore (where visibilitychange is unreliable).
			// All three feed __changeVisibility, which deduplicates to one call per real transition.
			this.__lastVisible = !documentTarget.hidden;
			const onVisibilityChange = () => this.__changeVisibility(!documentTarget.hidden);
			const onPageHide = () => this.__changeVisibility(false);
			// `pageshow` also fires on a plain page load, and a bfcache restore can land in a
			// background tab — so trust `document.hidden` instead of assuming visible.
			const onPageShow = () => this.__changeVisibility(!documentTarget.hidden);
			documentTarget.addEventListener("visibilitychange", onVisibilityChange);
			windowTarget.addEventListener("pagehide", onPageHide);
			windowTarget.addEventListener("pageshow", onPageShow);
			this.__visibilityListeners = [
				() => documentTarget.removeEventListener("visibilitychange", onVisibilityChange),
				() => windowTarget.removeEventListener("pagehide", onPageHide),
				() => windowTarget.removeEventListener("pageshow", onPageShow),
			];
		}
		catch (reason: any) {
			console.error(`app run error: ${reason}`);
			throw reason;
		}

		// Run the first navigation before onStared(): its navigate middleware always
		// closes the startup loading state (in a finally, even on error), so the app
		// can never get stuck "loading" if onStared throws.
		try {
			await this.nav({ data: context.data, abort: this.__abort.signal });
		}
		catch (reason: any) {
			if (reason !== NAV_OVERIDE_ERROR)
				throw reason;

			console.info(`app run nav overided`);
		}

		await this.onStared();

		console.info("app runned");

		return context;
	}

	/**
	 * Navigate application to url.
	 * @param options Navigate options.
	 * @returns Promise of navigated result.
	 */
	async nav<TData extends ContextData>(options?: NavigateOptions<TData> | string | null): Promise<NavigateContext<this, TData>> {
		const opt: NavigateOptions<TData> = (!options || typeof options === "string") ? { url: <string>options } : <NavigateOptions<TData>>options;
		let { url = null, query, replace = false, scope = null, data = <TData>{}, abort, clickElem = null } = opt;

		const isFirst = !this.__lastNav && !this.__execNav;
		const origin: FailureOrigin = (opt as OriginOptions)[SUBMIT_ORIGIN] ?? { source: isFirst ? "first" : "nav" };
		let navUrl: ParsedUrl;
		try {
			navUrl = urlHelper.parseUrl(this.env.basePath, url);
			if (query)
				urlHelper.extendQuery(navUrl, query);
		}
		catch (reason) {
			this.__reportNavigationError(origin, reason, abort);
			throw reason;
		}

		let action: NavigateAction;
		if (isFirst)
			action = "first";
		else {
			const isChangedUrl = this.__lastNav?.context.url.toLowerCase() !== navUrl.url.toLowerCase();
			const hasHash = !!navUrl.hash;

			if (isChangedUrl)
				action = "url-change"; // url changed
			else
				action = hasHash ? "hash" : "url-no-change";
		}

		const base = this.__beginNav<TData>(abort);

		const context: NavigateContext<this, TData> = {
			...this.__createContext<TData>(base, navUrl, isFirst ? "first" : "nav", action, data, replace),
			scope,
			clickElem
		};

		const currentNav: ExecuteNav<this, TData> = { method: "navigate", context, abort: base.navAbort, status: "work", origin };
		return await this.__execNavigate(currentNav, base.parentNav) as NavigateContext<this, TData>;
	}

	/**
	 * Reload page with nav.
	 */
	reload() {
		this.__abort.signal.throwIfAborted();

		return this.nav({ replace: true });
	}

	/**
	 * Global reload page in browser.
	 */
	restart() {
		this.__abort.signal.throwIfAborted();

		window.location.reload();
	}

	/**
	 * Destroy application: abort pending navigations, run the middleware "stop" chain and release listeners.
	 * @param contextData Stop context data.
	 * @returns Promise of the stop context.
	 */
	override async destroy<TData extends ContextData = ContextData>(contextData?: TData | null): Promise<StopContext<this, TData>> {
		if (this.__abort.signal.aborted)
			return Promise.reject(new Error('Application already destroyed.'));
		this.__abort.abort();

		console.info("app destroy begin");

		if (this.__execNav)
			this.__execNav.abort.abort();
		if (this.__lastNav)
			this.__lastNav.abort.abort();

		if (this.__globalSubmit)
			this.element?.removeEventListener("submit", this.__globalSubmit);

		if (this.__documentTarget) {
			if (this.__globalInvalid)
				this.__documentTarget.removeEventListener("invalid", this.__globalInvalid, true);

			if (this.__globalChange)
				this.__documentTarget.removeEventListener("change", this.__globalChange);

			delete this.__documentTarget;
		}

		if (this.__windowTarget) {
			if (this.__onPopStateHandler)
				this.__windowTarget.removeEventListener("popstate", this.__onPopStateHandler);

			delete this.__windowTarget;
		}

		this.__visibilityListeners?.forEach(off => off());
		delete this.__visibilityListeners;

		const destroyAbort = new AbortController();

		const context: StopContext<this, TData> = {
			abort: destroyAbort.signal,
			app: this,
			data: contextData || <TData>{}
		};

		try {
			await this.invoker.invoke("stop", context);

			console.info("app destroy success");

			return context;
		}
		catch (reason) {
			console.error(`app destroy error: ${reason}`);
			throw reason;
		}
		finally {
			// Release the current-page reference after the "stop" chain (which may read app.page).
			this.__page = null;
			super.destroy();
		}
	}

	/**
	 * Generate url of application base url.
	 * @param path Add optional path of base url.
	 * @param query Add optional query params.
	 * @param hash Add optional hash.
	 * @returns Relative url with base path.
	 */
	buildUrl(path?: string, query?: QueryParams | URLSearchParams | FormData, hash?: string): string {
		this.__abort.signal.throwIfAborted();

		return urlHelper.buildUrl(this.env.basePath, path, query, hash);
	}

	/**
	 * Drops the constraint validation marks left on the fields of a form. Walks `form.elements` rather
	 * than the subtree: a field bound by the `form` attribute lives elsewhere in the markup, yet takes
	 * part in the same validation.
	 */
	private __clearValidity(form: HTMLFormElement) {
		Array.from(form.elements).forEach(elem =>
			elem.classList.remove(CONSTANTS.InvalidElementClass, CONSTANTS.InvalidRequiredElementClass));
	}

	private async __onSubmit<TData extends ContextData>(options: SubmitOptions<TData> | HTMLFormElement) {
		const opt: SubmitOptions<TData> = options instanceof HTMLFormElement ? { form: <HTMLFormElement>options } : <SubmitOptions<TData>>options;
		const { form, button = null, query, data = <TData>{} } = opt;

		// Marks left by the previous attempt say nothing about this one: checkValidity puts them back
		// for the fields that are still invalid, and a submit that skips validation (formnovalidate,
		// e.g. an external sign-in button next to a required email) leaves the form clean.
		this.__clearValidity(form);

		if ((!button || !button.formNoValidate) && !form.checkValidity())
			throw new Error('Form is invalid.');

		// guard before applying any loading class, otherwise a rejected re-entrant
		// submit would leave the button stuck in the loading state
		if (form.classList.contains(CONSTANTS.LoadingElementClass))
			throw new Error('Form already submitting.');

		let replace = form.hasAttribute(CONSTANTS.NavUrlReplaceAttributeName);
		let method = form.method;
		let enctype = form.enctype;
		let url = form.action;

		if (button) {
			if (button.hasAttribute("formmethod"))
				method = button.formMethod;
			if (button.hasAttribute("formenctype"))
				enctype = button.formEnctype;
			if (button.hasAttribute("formaction"))
				url = button.formAction;

			button.classList.add(CONSTANTS.LoadingElementClass);

			if (button.hasAttribute(CONSTANTS.NavUrlReplaceAttributeName))
				replace = true;
		}

		form.classList.add(CONSTANTS.LoadingElementClass);

		const origin: FailureOrigin = { source: "submit", form, submitter: button ?? undefined };

		// Preparation can fail before nav or the submit middleware owns the failure.
		let dispatched = false;
		try {
			method = method.toUpperCase();
			if (method === "GET") {
				const getUrl = urlHelper.parseUrl(this.env.basePath, url);
				urlHelper.extendQuery(getUrl, new FormData(form));
				if (query)
					urlHelper.extendQuery(getUrl, query);

				const navOptions: NavigateOptions<TData> & OriginOptions = { url: getUrl.url, data: data, replace, abort: opt.abort, [SUBMIT_ORIGIN]: origin };
				dispatched = true;
				await this.nav(navOptions);
			}
			else {
				const navUrl = urlHelper.parseUrl(this.env.basePath, url);
				if (query)
					urlHelper.extendQuery(navUrl, query);

				const base = this.__beginNav<TData>(opt.abort);

				const context: SubmitContext<this, TData> = {
					...this.__createContext<TData>(base, navUrl, "submit", "submit", data, replace),
					form,
					button,
					method,
					enctype
				};

				const currentNav: ExecuteNav<this, TData> = { method: "submit", context, abort: base.navAbort, status: "work", origin };
				dispatched = true;
				await this.__execNavigate(currentNav, base.parentNav);
			}
		}
		catch (reason) {
			if (!dispatched)
				this.__reportNavigationError(origin, reason, opt.abort);
			throw reason;
		}
		finally {
			form.classList.remove(CONSTANTS.LoadingElementClass);

			if (button)
				button.classList.remove(CONSTANTS.LoadingElementClass);
		}
	}

	private __onPopState(_context: StartContext, event: PopStateEvent) {
		const popUrl = location.href;

		console.log(`popstate: ${popUrl}`, event.state);

		this.nav({ url: popUrl, data: { popstate: event.state } })
			.catch(() => { });
	}

	/**
	 * Run the `visibility` middleware chain on a real visibility transition (deduplicated).
	 *
	 * The chain is asynchronous, so a `hidden` transition caused by the user actually leaving
	 * the page is not guaranteed to complete — middlewares that must persist state on unload
	 * should do so synchronously.
	 */
	private __changeVisibility(visible: boolean) {
		if (visible === this.__lastVisible)
			return;
		this.__lastVisible = visible;

		const context: VisibilityContext<this> = {
			app: this,
			data: {},
			abort: this.__abort.signal,
			visible
		};

		console.info(`visibility: ${visible ? "visible" : "hidden"}`);

		this.invoker.invoke("visibility", context)
			.then(() => console.info(`visibility ${visible ? "visible" : "hidden"} success`))
			.catch(reason => console.error(`visibility error: ${reason}`));
	}

	/** Detect parent (overriding) navigation and compose the abort signal shared by a new navigation. */
	private __beginNav<TData extends ContextData>(abort?: AbortSignal): NavBase<this, TData> {
		let parentNav: ExecuteNav<this, TData> | undefined;
		if (this.__execNav && this.__execNav.status === "work") {
			parentNav = this.__execNav as ExecuteNav<this, TData>;

			parentNav.abort.abort(NAV_OVERIDE_ERROR);
			(parentNav.context as { overided: boolean }).overided = true;
		}

		const navAbort = new AbortController();
		const aborts: AbortSignal[] = [this.__abort.signal, navAbort.signal];
		if (abort)
			aborts.push(abort);

		return { parentNav, navAbort, abort: AbortSignal.any(aborts) };
	}

	/** Build the navigation context fields shared by nav and submit. */
	private __createContext<TData extends ContextData>(base: NavBase<this, TData>, navUrl: ParsedUrl, source: NavigateSource, action: NavigateAction, data: TData, replace: boolean): NavigateContext<this, TData> {
		const { parentNav, abort } = base;

		return {
			index: parentNav ? parentNav.context.index + 1 : 1,
			id: Guid.createGuid(),
			source,
			app: this,
			abort,
			current: this.__lastNav?.context as NavigateContext<this, TData>,
			parent: parentNav?.context as NavigateContext<this, TData>,
			overided: false,
			action,
			data,
			url: navUrl.url,
			origin: navUrl.origin,
			pathAndQuery: navUrl.relative,
			basePath: navUrl.basePath,
			path: navUrl.path,
			query: navUrl.query,
			hash: navUrl.hash,
			external: navUrl.external,
			replace,
			redirect: async (options?: NavigateOptions<TData> | string | null) => {
				abort.throwIfAborted();
				const result = await this.nav<TData>(options);
				abort.throwIfAborted();
				return result;
			}
		};
	}

	private __reportNavigationError(origin: FailureOrigin, reason: unknown, signal?: AbortSignal) {
		if (this.__abort.signal.aborted || signal?.aborted || (reason instanceof Error && reason.name === "AbortError"))
			return;

		// A failed redirect can reject before it supersedes the active navigation.
		if (this.__execNav?.status === "work")
			this.__execNav.reportedFailure = { reason };

		const { source, form, submitter } = origin;
		console.error(`${source} error (${reasonKind(reason)})`);

		const root = this.element;
		if (!root)
			return;

		// From the form, so that it can listen for its own failure; a form that has left the
		// root by now (re-rendered by the failed page) would carry the event nowhere.
		const target = form && root.contains(form) ? form : root;
		const detail: NavigationErrorDetail = form ? { source, reason, form, submitter } : { source, reason };
		target.dispatchEvent(new CustomEvent<NavigationErrorDetail>(NAVIGATION_ERROR_EVENT, { bubbles: true, detail }));
	}

	private async __execNavigate(nav: ExecuteNav<this>, parent?: ExecuteNav<this>) {
		if (parent)
			parent.overide = nav;

		try {
			console.info(`${nav.method} begin`, nav.context);

			nav.context.abort.throwIfAborted();
			this.__execNav = nav;

			await this.invoker.invoke(nav.method, nav.context);

			this.__lastNav = nav;

			nav.status = "success";
			console.info(`${nav.method} ${nav.status} ${nav.context.url}`);

			return nav.context;
		}
		catch (reason: any) {
			if (reason?.name === "AbortError") {
				nav.status = "cancelled";
				console.warn(`${nav.method} ${nav.status} ${nav.context.url}`);
			}
			else if (reason === NAV_OVERIDE_ERROR) {
				if (!nav.context.overided || !nav.overide)
					throw new Error("Nav is not overided.");

				nav.status = "overided";
				console.warn(`${nav.method} ${nav.status} ${nav.context.url}`);

				return nav.overide.context; // return redirected navigation
			}
			else {
				nav.status = "error";
				if (!nav.reportedFailure || nav.reportedFailure.reason !== reason)
					this.__reportNavigationError(nav.origin, reason, nav.context.abort);
			}

			throw reason;
		}
		finally {
			delete nav.reportedFailure;
		}
	}
}

interface NavBase<TApp extends Application = Application, TData extends ContextData = ContextData> {
	parentNav?: ExecuteNav<TApp, TData>;
	navAbort: AbortController;
	abort: AbortSignal;
}

interface ExecuteNav<TApp extends Application = Application, TData extends ContextData = ContextData> {
	method: "navigate" | "submit";
	context: NavigateContext<TApp, TData>;
	abort: AbortController;
	status: ExecuteStatus;
	/** Whom a failure of this navigation is reported for. */
	origin: FailureOrigin;
	reportedFailure?: { reason: unknown };
	overide?: ExecuteNav<TApp, TData>;
}

type ExecuteStatus = "work" | "success" | "overided" | "cancelled" | "error";