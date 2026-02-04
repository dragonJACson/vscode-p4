import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import {
    LanguageClient,
    LanguageClientOptions,
    RevealOutputChannelOn,
    ServerOptions,
    State,
    TransportKind
} from 'vscode-languageclient/node';
import { InactiveRegionsFeature, NotificationType as InactiveRegionsNotification } from './inactive-regions';

let client: LanguageClient | undefined;
let outputChannel: vscode.OutputChannel | undefined;
let traceOutputChannel: vscode.OutputChannel | undefined;
let statusItem: vscode.LanguageStatusItem | undefined;
let restartInProgress = false;
let restartQueued = false;
let serverVersion: string | undefined;
let indexingDetail: string | undefined;
let indexingBusy = false;

function log(message: string) {
    if (!outputChannel) {
        outputChannel = vscode.window.createOutputChannel('P4 Language Server');
    }
    outputChannel.appendLine(message);
}

function statusDetail(): string {
    return [indexingDetail, serverVersion].filter((v) => v && v.length > 0).join(' • ');
}

function updateStatus(
    status: string | undefined,
    severity: vscode.LanguageStatusSeverity,
    busy?: boolean,
    detail?: string
) {
    if (!statusItem) {
        return;
    }
    const name = statusItem.name ?? 'P4 Language Server';
    statusItem.text = status && status.length > 0 ? `${name}: ${status}` : name;
    statusItem.severity = severity;
    statusItem.busy = busy ?? false;
    statusItem.detail = detail ?? '';
}

async function stopClient(): Promise<void> {
    if (!client) {
        return;
    }
    log('Stopping P4 Language Server');
    const c = client;
    client = undefined;
    indexingBusy = false;
    indexingDetail = undefined;
    serverVersion = undefined;
    try {
        await c.stop();
    } catch (e: any) {
        log(`Failed to stop P4 Language Server: ${e?.message ?? String(e)}`);
        updateStatus('Error', vscode.LanguageStatusSeverity.Error);
        return;
    }
    updateStatus('Stopped', vscode.LanguageStatusSeverity.Information);
}

function looksLikeFilePath(value: string): boolean {
    return value.startsWith('~') || value.startsWith('.') || value.includes('/') || value.includes('\\');
}

function expandHome(value: string): string {
    if (!value.startsWith('~')) {
        return value;
    }
    const home = process.env.HOME;
    if (!home) {
        return value;
    }
    if (value === '~') {
        return home;
    }
    if (value.startsWith('~/')) {
        return path.join(home, value.slice(2));
    }
    return value;
}

function defaultServerCandidates(root: string): string[] {
    const exeName = process.platform === 'win32' ? 'p4-lsp.exe' : 'p4-lsp';
    return [
        path.join(root, 'target', 'debug', exeName),
        path.join(root, 'target', 'release', exeName),
        path.join(root, 'p4-lsp', 'target', 'debug', exeName),
        path.join(root, 'p4-lsp', 'target', 'release', exeName)
    ];
}

function resolveServerCommand(configuredPath: string, extensionRoot?: string): { command: string; cwd?: string } {
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const exeName = process.platform === 'win32' ? 'p4-lsp.exe' : 'p4-lsp';
    const defaultCwd = workspaceRoot ?? extensionRoot;

    configuredPath = expandHome(configuredPath);

    // If the user configured a relative path, resolve it from the workspace root.
    if (workspaceRoot && !path.isAbsolute(configuredPath)) {
        if (looksLikeFilePath(configuredPath)) {
            const candidate = path.join(workspaceRoot, configuredPath);
            if (fs.existsSync(candidate)) {
                return { command: candidate, cwd: defaultCwd };
            }
        }
    }

    if (extensionRoot && !path.isAbsolute(configuredPath)) {
        if (looksLikeFilePath(configuredPath)) {
            const candidate = path.join(extensionRoot, configuredPath);
            if (fs.existsSync(candidate)) {
                return { command: candidate, cwd: defaultCwd };
            }
        }
    }

    // If the user left the default, try common local build outputs in this repo.
    if (configuredPath === 'p4-lsp' || configuredPath === exeName) {
        const roots: string[] = [];
        if (workspaceRoot) {
            roots.push(workspaceRoot, path.dirname(workspaceRoot));
        }
        if (extensionRoot) {
            roots.push(extensionRoot, path.dirname(extensionRoot));
        }

        const seen = new Set<string>();
        for (const root of roots) {
            const resolvedRoot = path.resolve(root);
            if (seen.has(resolvedRoot)) {
                continue;
            }
            seen.add(resolvedRoot);
            for (const candidate of defaultServerCandidates(resolvedRoot)) {
                if (fs.existsSync(candidate)) {
                    return { command: candidate, cwd: defaultCwd };
                }
            }
        }
    }

    return { command: configuredPath, cwd: defaultCwd };
}

async function startClient(context: vscode.ExtensionContext): Promise<void> {
    const config = vscode.workspace.getConfiguration('p4.lsp');
    const enabled = config.get<boolean>('enabled', true);

    if (!enabled) {
        log('P4 LSP is disabled by configuration');
        updateStatus('Disabled', vscode.LanguageStatusSeverity.Information);
        return;
    }

    updateStatus('Starting', vscode.LanguageStatusSeverity.Information, true);

    const configuredServerPath = config.get<string>('path', 'p4-lsp');
    const resolved = resolveServerCommand(configuredServerPath, context.extensionPath);

    if (!outputChannel) {
        outputChannel = vscode.window.createOutputChannel('P4 Language Server');
    }
    if (!traceOutputChannel) {
        traceOutputChannel = vscode.window.createOutputChannel('P4 Language Server Trace');
    }

    log(`Configured server path: ${configuredServerPath}`);
    log(`Resolved server command: ${resolved.command}`);
    if (resolved.cwd) {
        log(`Server cwd: ${resolved.cwd}`);
    }

    if (looksLikeFilePath(resolved.command) && !fs.existsSync(resolved.command)) {
        const msg = `p4-lsp executable not found at: ${resolved.command}`;
        log(msg);
        updateStatus('Error', vscode.LanguageStatusSeverity.Error);
        vscode.window.showErrorMessage(msg);
        return;
    }
    if (looksLikeFilePath(resolved.command)) {
        try {
            fs.accessSync(resolved.command, fs.constants.X_OK);
        } catch {
            const msg = `p4-lsp is not executable: ${resolved.command}`;
            log(msg);
            updateStatus('Error', vscode.LanguageStatusSeverity.Error);
            vscode.window.showErrorMessage(msg);
            return;
        }
    }

    // Don't forcibly steal focus; reveal output on errors.
    outputChannel.show(false);

    const serverOptions: ServerOptions = {
        run: {
            command: resolved.command,
            transport: TransportKind.stdio,
            options: resolved.cwd ? { cwd: resolved.cwd } : undefined
        },
        debug: {
            command: resolved.command,
            transport: TransportKind.stdio,
            options: resolved.cwd ? { cwd: resolved.cwd } : undefined
        }
    };

    const clientOptions: LanguageClientOptions = {
        documentSelector: [{ scheme: 'file', language: 'p4' }],
        synchronize: {
            fileEvents: vscode.workspace.createFileSystemWatcher('**/*.p4')
        },
        outputChannel: outputChannel,
        traceOutputChannel: traceOutputChannel,
        revealOutputChannelOn: RevealOutputChannelOn.Error
    };

    client = new LanguageClient(
        'p4-lsp',
        'P4 Language Server',
        serverOptions,
        clientOptions
    );
    const inactiveRegionsFeature = new InactiveRegionsFeature(context, client);
    client.registerFeature(inactiveRegionsFeature);
    client.onNotification(
        InactiveRegionsNotification,
        inactiveRegionsFeature.handleNotification.bind(inactiveRegionsFeature)
    );
    context.subscriptions.push({
        dispose: () => inactiveRegionsFeature.clear()
    });

    try {
        client.onDidChangeState(({ newState }) => {
            if (newState === State.Running) {
                const version = client?.initializeResult?.serverInfo?.version;
                serverVersion = version;
                updateStatus('Running', vscode.LanguageStatusSeverity.Information, indexingBusy, statusDetail());
                return;
            }
            if (newState === State.Stopped) {
                indexingBusy = false;
                indexingDetail = undefined;
                serverVersion = undefined;
                updateStatus('Stopped', vscode.LanguageStatusSeverity.Information);
            }
        });
        client.onNotification('p4/indexStatus', (params: any) => {
            if (!statusItem) {
                return;
            }
            if (!params || typeof params.busy !== 'boolean') {
                return;
            }
            indexingBusy = params.busy;
            indexingDetail = typeof params.detail === 'string' ? params.detail : undefined;
            if (client && client.state === State.Running) {
                updateStatus('Running', vscode.LanguageStatusSeverity.Information, indexingBusy, statusDetail());
            }
        });
        await client.start();
        context.subscriptions.push({ dispose: () => { void stopClient(); } });
        log('P4 Language Server started');
    } catch (e: any) {
        const msg = e?.message ?? String(e);
        log(`Failed to start P4 Language Server: ${msg}`);
        updateStatus('Error', vscode.LanguageStatusSeverity.Error);
        if (e?.stack) {
            log(e.stack);
        }
        vscode.window.showErrorMessage(
            `Failed to start P4 Language Server: ${msg}. ` +
            `Check the "P4 Language Server" output channel for details.`
        );
        client = undefined;
        return;
    }

    context.subscriptions.push({
        dispose: () => {
            void stopClient();
        }
    });
}

async function restartClient(context: vscode.ExtensionContext): Promise<void> {
    if (restartInProgress) {
        restartQueued = true;
        return;
    }
    restartInProgress = true;
    try {
        await stopClient();
        await startClient(context);
    } finally {
        restartInProgress = false;
        if (restartQueued) {
            restartQueued = false;
            await restartClient(context);
        }
    }
}

export function activate(context: vscode.ExtensionContext) {
    try {
        const output = vscode.window.createOutputChannel('P4 Language Server');
        const traceOutput = vscode.window.createOutputChannel('P4 Language Server Trace');
        outputChannel = output;
        traceOutputChannel = traceOutput;
        context.subscriptions.push(outputChannel);
        context.subscriptions.push(traceOutputChannel);

        statusItem = vscode.languages.createLanguageStatusItem(
            'p4.lsp.status',
            [{ scheme: 'file', language: 'p4' }]
        );
        statusItem.name = 'P4 Language Server';
        statusItem.text = 'P4 Language Server';
        statusItem.command = { title: 'Show Output', command: 'p4.lsp.showOutput' };
        context.subscriptions.push(statusItem);

        log('Activating P4 Language Server extension');

        context.subscriptions.push(
            vscode.commands.registerCommand('p4.lsp.restart', async () => {
                try {
                    await restartClient(context);
                } catch (e: any) {
                    const msg = e?.message ?? String(e);
                    log(`Restart failed: ${msg}`);
                    updateStatus('Error', vscode.LanguageStatusSeverity.Error);
                    vscode.window.showErrorMessage(`P4: Restart failed: ${msg}`);
                }
            })
        );

        context.subscriptions.push(
            vscode.commands.registerCommand('p4.lsp.showOutput', () => {
                if (!outputChannel) {
                    outputChannel = vscode.window.createOutputChannel('P4 Language Server');
                }
                outputChannel.show(true);
            })
        );

        context.subscriptions.push(
            vscode.workspace.onDidChangeConfiguration((event) => {
                if (event.affectsConfiguration('p4.lsp')) {
                    void restartClient(context);
                }
            })
        );

        void startClient(context).catch((e: any) => {
            const msg = e?.message ?? String(e);
            log(`Failed to start client: ${msg}`);
            updateStatus('Error', vscode.LanguageStatusSeverity.Error);
        });
    } catch (e: any) {
        const msg = e?.message ?? String(e);
        vscode.window.showErrorMessage(`Failed to activate P4 Language Server extension: ${msg}`);
        if (outputChannel) {
            log(`Activation error: ${msg}`);
            if (e?.stack) {
                log(e.stack);
            }
        }
        throw e;
    }
}

export function deactivate(): Thenable<void> | undefined {
    if (!client) {
        return undefined;
    }
    return client.stop();
}
