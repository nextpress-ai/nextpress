import type { Express, Request } from 'express';
import type { Server } from 'node:http';
import { createServer } from 'node:http';
import { toNodeHandler } from 'better-auth/node';
import { auth } from '../lib/better-auth';
import { buildDeps } from './shared/deps';
import { initializeDefaultRolesAndSite } from './init/initialize-default';
import hooks from '../hooks';
import { createAuthRoutes } from './auth.routes';
import { createUsersRoutes } from './users.routes';
import { createPostsRoutes } from './posts.routes';
import { createTaxonomyRoutes } from './taxonomy.routes';
import { createPagesRoutes } from './pages.routes';
import { createPageTransferRoutes } from './page-transfer.routes';
import { createDocsRoutes } from './docs.routes';
import { createFormsRoutes } from './forms.routes';
import { createBlogsRoutes } from './blogs.routes';
import { createCommentsRoutes } from './comments.routes';
import { createMediaRoutes } from './media.routes';
import { createTemplatesRoutes } from './templates.routes';
import { createThemesRoutes } from './themes.routes';
import { createPluginsRoutes } from './plugins.routes';
import { createOptionsRoutes } from './options.routes';
import { createSettingsRoutes } from './settings.routes';
import { createSiteRoutes } from './site.routes';
import { createSitesRoutes } from './sites.routes';
import { createDashboardRoutes } from './dashboard.routes';
import { createPreviewRoutes } from './preview.routes';
import { createApiKeysRoutes } from './api-keys.routes';
import { createPublicRoutes } from './public.routes';
import { createRenderRoutes } from './render.routes';
import { createAgentPageRoutes } from './agent-pages.routes';
import { createSitemapRoutes } from './sitemap.routes';
import { createSetupRoutes } from './setup.routes';
import { createWordPressImportRoutes } from './import.wordpress.routes';
import { createSystemRoutes } from './system.routes';
import { createAiBuilderRoutes } from './ai-builder.routes';
import { createAiAssistantRoutes } from './ai-builder-chat.routes';
import { createAssistantChatBodyParser, createAssistantChatsRoutes } from './assistant-chats.routes';
import { createAiSettingsService, createConnectionTester, lookupHostAddresses } from '../lib/ai-builder';

/** Big enough for a long page tree plus the recent chat. */
const AI_CHAT_BODY_LIMIT = '4mb';
import { getAuthSecret, getNodeEnv, getPluginsDir, getWasmCacheDir } from '../config';
import {
  createNextpressPluginRepository,
  createNextpressPluginStorage,
  createNextpressResourceGateway,
  createPluginManager,
  seedBuiltinSamplePlugin,
} from '../lib/plugins';
import { requireSessionAuth } from '../auth';
import { createAccount, createSignUpGate } from '../lib/accounts';
import { createInviteService } from '../lib/invites/invite-service';
import { createAccessRoutes } from './access.routes';
import { createInvitesRoutes } from './invites.routes';
import { createSitePeopleRoutes } from './site-people.routes';
import { setupCheck } from '../middleware/setupCheck';
import { apiKeyScopeEnforcer } from '../middleware/api-key-scope-enforcer';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveFirstExistingPath(paths: string[]): string | null {
  const found = paths.find((candidate) => fs.existsSync(candidate));
  return found ?? null;
}

/**
 * Orchestrates all route registration for the NextPress application.
 * Initializes dependencies, sets up auth, mounts all route modules,
 * and returns the configured HTTP server.
 *
 * This is the main entry point for routing configuration.
 *
 * @param app - Express application instance
 * @returns Configured HTTP server ready to listen
 */
export async function registerRoutes(app: Express): Promise<Server> {
  // Build dependency injection container
  const deps = await buildDeps();

  // Initialize default roles and site on first run
  await initializeDefaultRolesAndSite(deps);

  // Compatibility CMS user endpoint (must register before Better Auth catch-all)
  app.use('/api/auth', createAuthRoutes(deps));
  app.use('/api/auth/api-keys', createApiKeysRoutes(deps));

  // Each site decides whether visitors may make accounts; checked before Better Auth sees a web sign-up.
  app.use('/api/auth/sign-up', createSignUpGate({ models: deps.models }));

  // Better Auth handler (sign-in, sign-up, sign-out, get-session, etc.)
  app.all('/api/auth/*', toNodeHandler(auth));

  // The assistant posts the whole page open in the editor, so it gets a larger limit than the app-wide default.
  // Registered first: the general parser below skips a body that is already read.
  app.use('/api/ai-builder/chat', express.json({ limit: AI_CHAT_BODY_LIMIT }));

  // A saved assistant chat can be 256 KB: read it after sign-in, with its own limit. Same order rule as above.
  const getSessionUserId = (req: Request) => deps.authService.getCurrentUserId(req);
  app.put(
    '/api/assistant/chats/:chatId',
    createAssistantChatBodyParser({ requireSession: requireSessionAuth, getUserId: getSessionUserId }),
  );

  // JSON body parsing for all non-Better-Auth routes
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: false, limit: '2mb' }));

  // ============================================
  // Setup Wizard Routes (must be before setupCheck middleware)
  // ============================================
  app.use('/api/setup', createSetupRoutes(deps));

  // Health check endpoint for container orchestration (before setupCheck so it's always accessible)
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  // Setup check middleware - redirects to wizard if not configured
  app.use(setupCheck);

  // Enforce API key scopes before protected route handlers run
  app.use(apiKeyScopeEnforcer);

  // Fire WordPress-style 'init' action hook
  hooks.doAction('init');

  // ============================================
  // Mount route modules
  // ============================================

  app.use('/api/users', createUsersRoutes(deps, { createAccount }));
  app.use('/api/access', createAccessRoutes(deps));
  app.use('/api/site-people', createSitePeopleRoutes(deps));
  app.use('/api/invites', createInvitesRoutes({ ...deps, invites: createInviteService({ models: deps.models, createAccount }) }));

  app.use('/api/posts', createPostsRoutes(deps));
  app.use('/api', createTaxonomyRoutes(deps));
  app.use('/api/pages', createPagesRoutes(deps));
  app.use('/api/page-transfer', createPageTransferRoutes(deps));
  app.use('/api/docs', createDocsRoutes(deps));
  app.use('/api/forms', createFormsRoutes(deps));
  app.use('/api/blogs', createBlogsRoutes(deps));

  app.use('/api/comments', createCommentsRoutes(deps));
  app.use('/api/media', createMediaRoutes(deps));

  const pluginManager = createPluginManager({
    repository: createNextpressPluginRepository(deps.models),
    resources: createNextpressResourceGateway(deps.models),
    storage: createNextpressPluginStorage(deps.models),
    wasmCacheDir: getWasmCacheDir(),
  });
  hooks.attachPluginDispatcher(pluginManager, async (args) => {
    const primary = args[0];
    if (!primary || typeof primary !== 'object') return null;
    const record = primary as { blogId?: unknown; postId?: unknown };
    if (typeof record.blogId === 'string' && record.blogId) {
      const blog = await deps.models.blogs.findById(record.blogId);
      return blog?.siteId ?? null;
    }
    if (typeof record.postId === 'string' && record.postId) {
      const post = await deps.models.posts.findById(record.postId);
      if (!post?.blogId) return null;
      const blog = await deps.models.blogs.findById(post.blogId);
      return blog?.siteId ?? null;
    }
    return null;
  });

  app.use('/api/templates', createTemplatesRoutes(deps));
  // Mount themes routes at /api to handle /themes and /hooks
  app.use('/api', createThemesRoutes(deps));
  app.use('/api', createPluginsRoutes(deps, { pluginManager }));

  app.use('/api/options', createOptionsRoutes(deps));
  app.use('/api/settings', createSettingsRoutes(deps));
  app.use('/api/sites', createSitesRoutes(deps));
  app.use('/api/site', createSiteRoutes(deps));
  app.use('/api/dashboard', createDashboardRoutes(deps));
  app.use('/api/import/wordpress', createWordPressImportRoutes(deps));
  app.use('/api/system', createSystemRoutes(deps));
  const aiSettings = createAiSettingsService({
    models: deps.models,
    getSecret: getAuthSecret,
    isProduction: getNodeEnv() === 'production',
    resolveDns: lookupHostAddresses,
    now: () => new Date(),
    testConnection: createConnectionTester({ models: deps.models, resolveDns: lookupHostAddresses }),
  });
  const aiRouteBase = {
    models: deps.models,
    requireSession: requireSessionAuth,
    getUserId: (req: Request) => deps.authService.getCurrentUserId(req),
    service: aiSettings,
  };
  app.use('/api/ai-builder', createAiBuilderRoutes(aiRouteBase));
  app.use('/api/ai-builder', createAiAssistantRoutes({ ...aiRouteBase, resolveDns: lookupHostAddresses }));
  app.use(
    '/api/assistant/chats',
    createAssistantChatsRoutes({ models: deps.models, requireSession: requireSessionAuth, getUserId: getSessionUserId }),
  );

  app.use('/api/preview', createPreviewRoutes(deps));
  app.use('/api/public', createPublicRoutes(deps));

  // /llms.txt and /<page>.md for AI tools. First, so a dotted address never reaches the page route.
  app.use('/', createAgentPageRoutes(deps));
  app.use('/', createSitemapRoutes(deps));

  // Mount HTML rendering routes (must come before static routes)
  app.use('/', createRenderRoutes(deps));

  // Vendor files for published pages (animation libraries, etc.)
  // In the image the server runs as dist/index.js, so the built files sit next to it in
  // dist/public/vendor. That spot comes first: when it was missing, /vendor/* returned 404 in
  // production and entry-faded sections of live pages never appeared.
  const vendorCandidates = (filename: string, ...extra: string[]): string[] => [
    path.join(__dirname, 'public/vendor', filename),
    path.join(process.cwd(), 'dist/public/vendor', filename),
    path.join(__dirname, '../../dist/public/vendor', filename),
    path.join(process.cwd(), 'client/public/vendor', filename),
    ...extra,
  ];
  const vendorFileSources: Record<string, string[]> = {
    'animate.min.css': vendorCandidates(
      'animate.min.css',
      path.join(process.cwd(), 'client/src/lib/animate.min.css'),
      path.join(process.cwd(), 'node_modules/animate.css/animate.min.css'),
    ),
    'entry-animations.js': vendorCandidates('entry-animations.js'),
    'header-scroll.js': vendorCandidates('header-scroll.js'),
    'popup.js': vendorCandidates('popup.js'),
    'form.js': vendorCandidates('form.js'),
    'select.js': vendorCandidates('select.js'),
    // Search in the browser (search.js loads it on first use). Served from the package, as animate.css is; the image installs production packages.
    'minisearch.js': vendorCandidates('minisearch.js', path.join(process.cwd(), 'node_modules/minisearch/dist/umd/index.js')),
  };

  for (const [filename, candidates] of Object.entries(vendorFileSources)) {
    app.get(`/vendor/${filename}`, (_req, res) => {
      const resolved = candidates.find((candidate) => fs.existsSync(candidate));
      if (!resolved) {
        console.error('[vendor] Published page asset missing', { atFunction: 'serveVendorFile', filename, candidates });
        res.status(404).send('Vendor asset not found');
        return;
      }
      res.sendFile(path.resolve(resolved));
    });
  }

  // Everything else in vendor/ (e.g. post-list-overlay.js), from wherever the build put it.
  [path.join(__dirname, 'public/vendor'), path.join(process.cwd(), 'dist/public/vendor'), path.join(__dirname, '../../dist/public/vendor')]
    .filter((dir) => fs.existsSync(dir))
    .forEach((dir) => app.use('/vendor', express.static(dir)));

  if (app.get('env') !== 'development') {
    const adminIndexPath = resolveFirstExistingPath([
      // Most common when the server is bundled into `dist/` (tsup single-file).
      path.resolve(__dirname, 'public/index.html'),
      // Common when running from source layouts with nested `server/` output structure.
      path.resolve(__dirname, '../../dist/public/index.html'),
      // Fallbacks for differing container WORKDIR / build layouts.
      path.resolve(process.cwd(), 'dist/public/index.html'),
      '/app/dist/public/index.html',
      '/dist/public/index.html',
    ]);

    if (!adminIndexPath) {
      throw new Error(
        [
          'Missing admin build file: dist/public/index.html.',
          'Tried common locations relative to the runtime bundle and working directory.',
          'Fix by ensuring the release image includes the Vite build output (dist/public).',
        ].join(' '),
      );
    }

    // Admin static assets
    const adminDistAssetsPath = path.resolve(path.dirname(adminIndexPath), 'assets');

    app.use(
      '/admin/assets',
      express.static(adminDistAssetsPath)
    );

    // Admin SPA routes
    app.get('/admin', (_req, res) => {
      res.sendFile(adminIndexPath);
    });
    app.get('/admin/*', (_req, res) => {
      res.sendFile(adminIndexPath);
    });
  }

  // Serve uploaded files
  app.use('/uploads', express.static(deps.uploadDir));

  // Create HTTP server
  const httpServer = createServer(app);

  // Signal that NextPress is fully loaded
  hooks.doAction('wp_loaded');

  // Seed built-in sample plugin (inactive by default) and warm up active plugin sidecars
  // right after NextPress loads so live requests never pay isolate cold-start latency.
  void seedBuiltinSamplePlugin({
    models: deps.models,
    pluginsRootDir: getPluginsDir(),
  }).then(() =>
    pluginManager.warmupActivePlugins().then((result) => {
      if (result.warmed > 0 || result.failed > 0) {
        console.info('[plugins] Boot warmup finished', {
          atFunction: 'registerRoutes.warmupActivePlugins',
          warmed: result.warmed,
          failed: result.failed,
        });
      }
    }),
  ).catch((error) => {
    console.error('[plugins] Boot warmup error', {
      atFunction: 'registerRoutes.warmupActivePlugins',
      error,
    });
  });

  const shutdownPlugins = () => {
    void pluginManager.shutdown();
  };
  process.once('SIGINT', shutdownPlugins);
  process.once('SIGTERM', shutdownPlugins);

  return httpServer;
}
