import path from "node:path";
import fs from "node:fs";
import {
	app,
	BrowserWindow,
	Menu,
	clipboard,
	Tray,
	dialog,
	nativeImage,
	session,
	shell,
	screen,
} from "electron";
import electronUpdater from "electron-updater";
import {
	resolveAppUrl,
	isAppUrl,
	isExternalOpenable,
	readInboxUnread,
	macDownloadUrl,
	isAllowedPermission,
	sanitizeBounds,
} from "./utils.js";

const { autoUpdater } = electronUpdater;
const __dirname = import.meta.dirname;

const APP_ORIGIN = resolveAppUrl(process.env.LUWEI_MAIL_URL);
const START_URL = `${APP_ORIGIN}/inbox`;
const UPDATE_INTERVAL_MS = 4 * 60 * 60 * 1000;
const BADGE_INTERVAL_MS = 60 * 1000;
const IS_MAC = process.platform === "darwin";

/** @type {BrowserWindow | null} */
let mainWindow = null;
/** @type {Tray | null} */
let tray = null;
let quitting = false;
let manualUpdateCheck = false;
let updateReady = false;
/** Endereço que falhou ao carregar, enquanto a tela "sem conexão" está aberta. */
let offlineTarget = null;
let offlineTimer = null;

if (!app.requestSingleInstanceLock()) {
	app.quit();
} else {
	app.on("second-instance", () => showWindow());
	app.whenReady().then(start);
}

app.setAppUserModelId("br.com.luwei.mail");

// ---------------------------------------------------------------- janela

const statePath = () => path.join(app.getPath("userData"), "window-state.json");

function loadWindowState() {
	try {
		const saved = JSON.parse(fs.readFileSync(statePath(), "utf8"));
		return { bounds: sanitizeBounds(saved.bounds, screen.getAllDisplays()), maximized: saved.maximized === true };
	} catch {
		return { bounds: null, maximized: false };
	}
}

function saveWindowState() {
	if (!mainWindow || mainWindow.isDestroyed()) return;
	try {
		fs.writeFileSync(
			statePath(),
			JSON.stringify({ bounds: mainWindow.getNormalBounds(), maximized: mainWindow.isMaximized() }),
		);
	} catch {
		// Só preferência de layout: perder não é problema.
	}
}

function createWindow() {
	const state = loadWindowState();
	mainWindow = new BrowserWindow({
		width: 1360,
		height: 860,
		...(state.bounds ?? {}),
		minWidth: 400,
		minHeight: 500,
		show: false,
		title: "Luwei Mail",
		backgroundColor: "#0c0a0f",
		icon: path.join(__dirname, "tray.png"),
		autoHideMenuBar: !IS_MAC,
		webPreferences: {
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
			spellcheck: true,
			// O tempo real (WebSocket + heartbeat) precisa continuar com a janela escondida.
			backgroundThrottling: false,
		},
	});
	if (state.maximized) mainWindow.maximize();

	const { webContents } = mainWindow;
	webContents.setUserAgent(desktopUserAgent(webContents.getUserAgent()));

	mainWindow.once("ready-to-show", () => mainWindow?.show());
	mainWindow.on("resize", debounce(saveWindowState, 500));
	mainWindow.on("move", debounce(saveWindowState, 500));
	mainWindow.on("close", (event) => {
		saveWindowState();
		if (quitting) return;
		// Fechar a janela mantém o app vivo para receber notificações (bandeja/Dock).
		event.preventDefault();
		mainWindow?.hide();
	});

	webContents.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
		// -3 = navegação abortada (troca de rota), não é falha de rede.
		if (!isMainFrame || code === -3 || !isAppUrl(url, APP_ORIGIN)) return;
		showOffline(url, `${description} (${code})`);
	});
	// A tela offline pede nova tentativa mudando o hash; o destino nunca vem dela.
	webContents.on("did-navigate-in-page", (_event, url) => {
		if (offlineTarget && url.startsWith("file:") && url.includes("#tentar-")) retryOffline();
	});
	webContents.on("did-navigate", (_event, url) => {
		if (isAppUrl(url, APP_ORIGIN)) clearOffline();
	});

	webContents.on("page-title-updated", () => void refreshBadge());
	webContents.on("context-menu", (_event, params) => buildContextMenu(params).popup({ window: mainWindow ?? undefined }));

	void mainWindow.loadURL(START_URL);
}

function showOffline(url, detail) {
	offlineTarget = url;
	void mainWindow?.loadFile(path.join(__dirname, "offline.html"), { query: { erro: detail } });
	clearInterval(offlineTimer);
	offlineTimer = setInterval(retryOffline, 15_000);
}

function retryOffline() {
	if (!offlineTarget || !mainWindow || mainWindow.isDestroyed()) return;
	void mainWindow.loadURL(isAppUrl(offlineTarget, APP_ORIGIN) ? offlineTarget : START_URL);
}

function clearOffline() {
	offlineTarget = null;
	clearInterval(offlineTimer);
	offlineTimer = null;
}

function showWindow() {
	if (!mainWindow || mainWindow.isDestroyed()) {
		createWindow();
		return;
	}
	if (mainWindow.isMinimized()) mainWindow.restore();
	mainWindow.show();
	mainWindow.focus();
}

function desktopUserAgent(base) {
	// Mantém o Chrome real (Turnstile, detecção de recursos) e identifica o app.
	const cleaned = base.replace(/\s(Electron|LuweiMail|luwei-mail-desktop)\/\S+/g, "");
	return `${cleaned} LuweiMailDesktop/${app.getVersion()}`;
}

// ---------------------------------------------------------------- sessão e permissões

function configureSession() {
	const ses = session.defaultSession;
	ses.setPermissionRequestHandler((webContents, permission, callback) => {
		callback(isAppUrl(webContents.getURL(), APP_ORIGIN) && isAllowedPermission(permission));
	});
	ses.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
		const origin = requestingOrigin || webContents?.getURL() || "";
		return isAppUrl(origin, APP_ORIGIN) && isAllowedPermission(permission);
	});
	if (!IS_MAC) ses.setSpellCheckerLanguages(["pt-BR", "en-US"]);
}

// ---------------------------------------------------------------- não lidas (Dock, barra do Linux, bandeja)

async function refreshBadge() {
	if (!mainWindow || mainWindow.isDestroyed()) return;
	let unread = 0;
	try {
		// Usa a mesma sessão (cookie de login) da janela.
		const response = await session.defaultSession.fetch(`${APP_ORIGIN}/api/messages/counts`, {
			headers: { accept: "application/json" },
		});
		// Sessão encerrada (401/403): zera o contador em vez de manter o último valor.
		if (response.status === 401 || response.status === 403) unread = 0;
		else if (!response.ok) return;
		else unread = readInboxUnread(await response.json());
	} catch {
		return;
	}
	app.setBadgeCount(unread);
	tray?.setToolTip(unread > 0 ? `Luwei Mail — ${unread} não lida(s)` : "Luwei Mail");
	if (process.platform === "win32") mainWindow.flashFrame(unread > 0 && !mainWindow.isFocused());
}

// ---------------------------------------------------------------- menus

function buildContextMenu(params) {
	const items = [];
	for (const suggestion of params.dictionarySuggestions.slice(0, 5)) {
		items.push({ label: suggestion, click: () => mainWindow?.webContents.replaceMisspelling(suggestion) });
	}
	if (params.misspelledWord) {
		items.push({
			label: "Adicionar ao dicionário",
			click: () => mainWindow?.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord),
		});
		items.push({ type: "separator" });
	}
	if (params.linkURL) {
		items.push({ label: "Abrir link no navegador", click: () => isExternalOpenable(params.linkURL) && shell.openExternal(params.linkURL) });
		items.push({ label: "Copiar endereço do link", click: () => clipboard.writeText(params.linkURL) });
		items.push({ type: "separator" });
	}
	if (params.mediaType === "image" && params.srcURL) {
		items.push({ label: "Salvar imagem como…", click: () => mainWindow?.webContents.downloadURL(params.srcURL) });
		items.push({ label: "Copiar imagem", click: () => mainWindow?.webContents.copyImageAt(params.x, params.y) });
		items.push({ type: "separator" });
	}
	const { editFlags } = params;
	if (params.isEditable) {
		items.push(
			{ label: "Desfazer", role: "undo", enabled: editFlags.canUndo },
			{ label: "Refazer", role: "redo", enabled: editFlags.canRedo },
			{ type: "separator" },
			{ label: "Recortar", role: "cut", enabled: editFlags.canCut },
		);
	}
	items.push({ label: "Copiar", role: "copy", enabled: editFlags.canCopy });
	if (params.isEditable) {
		items.push(
			{ label: "Colar", role: "paste", enabled: editFlags.canPaste },
			{ label: "Colar sem formatação", role: "pasteAndMatchStyle", enabled: editFlags.canPaste },
		);
	}
	items.push({ label: "Selecionar tudo", role: "selectAll" });
	return Menu.buildFromTemplate(items);
}

function buildAppMenu() {
	const template = [
		...(IS_MAC
			? [{
				label: "Luwei Mail",
				submenu: [
					{ label: "Sobre o Luwei Mail", role: "about" },
					{ label: "Verificar atualizações…", click: () => checkForUpdates(true) },
					{ type: "separator" },
					{ label: "Ocultar Luwei Mail", role: "hide" },
					{ label: "Ocultar outros", role: "hideOthers" },
					{ label: "Mostrar todos", role: "unhide" },
					{ type: "separator" },
					{ label: "Sair do Luwei Mail", accelerator: "Cmd+Q", click: quit },
				],
			}]
			: [{
				label: "Arquivo",
				submenu: [{ label: "Sair", accelerator: "Ctrl+Q", click: quit }],
			}]),
		{
			label: "Editar",
			submenu: [
				{ label: "Desfazer", role: "undo" },
				{ label: "Refazer", role: "redo" },
				{ type: "separator" },
				{ label: "Recortar", role: "cut" },
				{ label: "Copiar", role: "copy" },
				{ label: "Colar", role: "paste" },
				{ label: "Colar sem formatação", role: "pasteAndMatchStyle" },
				{ label: "Selecionar tudo", role: "selectAll" },
			],
		},
		{
			label: "Exibir",
			submenu: [
				{ label: "Recarregar", role: "reload" },
				{ label: "Voltar", accelerator: IS_MAC ? "Cmd+[" : "Alt+Left", click: () => mainWindow?.webContents.navigationHistory.goBack() },
				{ label: "Avançar", accelerator: IS_MAC ? "Cmd+]" : "Alt+Right", click: () => mainWindow?.webContents.navigationHistory.goForward() },
				{ type: "separator" },
				{ label: "Tamanho real", role: "resetZoom" },
				{ label: "Aumentar zoom", role: "zoomIn" },
				{ label: "Diminuir zoom", role: "zoomOut" },
				{ type: "separator" },
				{ label: "Tela cheia", role: "togglefullscreen" },
				{ label: "Ferramentas do desenvolvedor", role: "toggleDevTools" },
			],
		},
		{
			label: "Janela",
			submenu: [
				{ label: "Minimizar", role: "minimize" },
				{ label: "Fechar janela", accelerator: IS_MAC ? "Cmd+W" : "Ctrl+W", click: () => mainWindow?.hide() },
			],
		},
		{
			label: "Ajuda",
			submenu: [
				...(IS_MAC ? [] : [{ label: "Verificar atualizações…", click: () => checkForUpdates(true) }]),
				{ label: "Abrir no navegador", click: () => shell.openExternal(mainWindow?.webContents.getURL() || START_URL) },
				{ label: `Versão ${app.getVersion()}`, enabled: false },
			],
		},
	];
	Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createTray() {
	if (IS_MAC) return; // No macOS o Dock cumpre esse papel.
	const icon = nativeImage.createFromPath(path.join(__dirname, "tray.png")).resize({ width: 16, height: 16 });
	tray = new Tray(icon);
	tray.setToolTip("Luwei Mail");
	tray.setContextMenu(Menu.buildFromTemplate([
		{ label: "Abrir Luwei Mail", click: showWindow },
		{ label: "Verificar atualizações…", click: () => checkForUpdates(true) },
		{ type: "separator" },
		{ label: "Sair", click: quit },
	]));
	tray.on("click", showWindow);
}

function quit() {
	quitting = true;
	app.quit();
}

// ---------------------------------------------------------------- atualização automática

function configureUpdater() {
	// macOS só aceita instalar sozinho app assinado pela Apple. Sem assinatura, o app
	// avisa da versão nova e um botão baixa o instalador; Windows e Linux instalam sozinhos.
	autoUpdater.autoDownload = !IS_MAC;
	autoUpdater.autoInstallOnAppQuit = !IS_MAC;
	autoUpdater.logger = console;

	autoUpdater.on("update-not-available", () => {
		if (!manualUpdateCheck) return;
		manualUpdateCheck = false;
		void dialog.showMessageBox({ type: "info", message: "Você já está na versão mais recente.", detail: `Luwei Mail ${app.getVersion()}` });
	});
	autoUpdater.on("update-available", (info) => {
		if (IS_MAC) {
			manualUpdateCheck = false;
			void offerMacDownload(info.version);
			return;
		}
		if (!manualUpdateCheck) return;
		manualUpdateCheck = false;
		void dialog.showMessageBox({ type: "info", message: `Baixando a versão ${info.version}…`, detail: "Avisaremos quando estiver pronta." });
	});
	autoUpdater.on("error", (error) => {
		console.error("[atualização]", error);
		if (!manualUpdateCheck) return;
		manualUpdateCheck = false;
		void dialog.showMessageBox({ type: "warning", message: "Não foi possível verificar atualizações.", detail: String(error?.message ?? error) });
	});
	autoUpdater.on("update-downloaded", async (info) => {
		if (updateReady) return;
		updateReady = true;
		const { response } = await dialog.showMessageBox({
			type: "info",
			buttons: ["Reiniciar agora", "Depois"],
			defaultId: 0,
			cancelId: 1,
			message: `Nova versão do Luwei Mail (${info.version}) pronta`,
			detail: "Reinicie para aplicar. Se preferir, ela será instalada quando você fechar o app.",
		});
		if (response === 0) {
			quitting = true;
			autoUpdater.quitAndInstall();
		}
	});
}

let offeredMacVersion = null;

async function offerMacDownload(version) {
	if (offeredMacVersion === version) return; // um aviso por versão a cada abertura do app
	offeredMacVersion = version;
	const { response } = await dialog.showMessageBox({
		type: "info",
		buttons: ["Baixar atualização", "Depois"],
		defaultId: 0,
		cancelId: 1,
		message: `Nova versão do Luwei Mail (${version}) disponível`,
		detail: "Clique em Baixar, abra o arquivo baixado e arraste o Luwei Mail para Aplicativos, substituindo o atual.",
	});
	if (response === 0) void shell.openExternal(macDownloadUrl(version));
}

function checkForUpdates(manual = false) {
	if (!app.isPackaged) {
		if (manual) void dialog.showMessageBox({ type: "info", message: "Atualização automática só funciona no app instalado." });
		return;
	}
	if (updateReady) {
		// Sem isso o "close" da janela é interceptado (esconde em vez de fechar) e a instalação não acontece.
		quitting = true;
		autoUpdater.quitAndInstall();
		return;
	}
	manualUpdateCheck = manual;
	autoUpdater.checkForUpdates().catch((error) => console.error("[atualização]", error));
}

// ---------------------------------------------------------------- ciclo de vida

function start() {
	configureSession();
	buildAppMenu();
	createWindow();
	createTray();
	configureUpdater();
	checkForUpdates();
	setInterval(() => checkForUpdates(), UPDATE_INTERVAL_MS);
	setInterval(() => void refreshBadge(), BADGE_INTERVAL_MS);
}

app.on("activate", showWindow);
app.on("before-quit", () => {
	quitting = true;
});
app.on("window-all-closed", () => {
	// Janelas extras (popups) fecham normalmente; a principal só some com "Sair".
});

// Vale para a janela principal e para popups do próprio app: só a origem do servidor
// roda dentro do app, links externos abrem no navegador padrão e webviews são bloqueadas.
app.on("web-contents-created", (_event, contents) => {
	contents.on("will-attach-webview", (event) => event.preventDefault());
	contents.setWindowOpenHandler(({ url }) => {
		if (isAppUrl(url, APP_ORIGIN)) {
			return {
				action: "allow",
				overrideBrowserWindowOptions: {
					autoHideMenuBar: true,
					webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
				},
			};
		}
		if (isExternalOpenable(url)) void shell.openExternal(url);
		return { action: "deny" };
	});
	contents.on("will-navigate", (event, url) => {
		if (isAppUrl(url, APP_ORIGIN)) return;
		event.preventDefault();
		if (isExternalOpenable(url)) void shell.openExternal(url);
	});
});

function debounce(fn, wait) {
	let timer = null;
	return (...args) => {
		clearTimeout(timer);
		timer = setTimeout(() => fn(...args), wait);
	};
}
