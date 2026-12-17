package main

import (
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"time"
)

func main() {
	addrFlag := flag.String("addr", "", "listen address (default 127.0.0.1:8787)")
	configFlag := flag.String("config", "", "daemon config JSON (default ../config/daemon.json)")
	bootstrapFlag := flag.Bool("bootstrap-admin", false, "create the first local admin and exit")
	adminUsername := flag.String("admin-username", "", "admin username for -bootstrap-admin")
	adminPassword := flag.String("admin-password", "", "admin password for -bootstrap-admin (prefer RLS_ADMIN_PASSWORD)")
	flag.Parse()

	raw := *addrFlag
	if raw == "" {
		raw = os.Getenv("RLS_DAEMON_ADDR")
	}

	configPath := *configFlag
	if configPath == "" {
		configPath = os.Getenv("RLS_DAEMON_CONFIG")
	}
	if configPath == "" {
		configPath = "../config/daemon.json"
	}
	repos, err := loadRepos(configPath)
	if err != nil {
		log.Fatal(err)
	}

	authCfg, err := loadAuthConfig(configPath)
	if err != nil {
		log.Fatal(err)
	}
	addr, err := resolveAddrWithMode(raw, authCfg != nil)
	if err != nil {
		log.Fatal(err)
	}
	if *bootstrapFlag {
		if authCfg == nil {
			log.Fatal("auth.mode=local is required for -bootstrap-admin")
		}
		password := *adminPassword
		if password == "" {
			password = os.Getenv("RLS_ADMIN_PASSWORD")
		}
		created, err := bootstrapAdmin(authCfg, *adminUsername, password)
		if err != nil {
			log.Fatal(err)
		}
		fmt.Printf("created admin %q; one-time password: %s\n", *adminUsername, created)
		return
	}

	var authSvc *authService
	if authCfg != nil {
		authSvc, err = newAuthService(authCfg, repos)
		if err != nil {
			log.Fatal(err)
		}
		defer authSvc.close()
		capabilities = append(capabilities, "auth")
	}

	ptyCfg, err := loadPtyConfig(configPath)
	if err != nil {
		log.Fatal(err)
	}
	shellUser, err := resolvePtyUser(ptyCfg)
	if err != nil {
		log.Fatal(err)
	}
	if shellUser != nil {
		log.Printf("pty shell user: %s", shellUser.Username)
	}

	upstream, err := loadOpenCodeUpstream(configPath)
	if err != nil {
		log.Fatal(err)
	}
	uiAddr, err := loadOpenCodeUIAddr(configPath)
	if err != nil {
		log.Fatal(err)
	}
	publicUIURL, err := loadOpenCodeUIURL(configPath)
	if err != nil {
		log.Fatal(err)
	}
	// One resolver for both the API proxy and the framed UI: the admin gets the
	// configured server, a hosted user their own instance.
	uiPassword := os.Getenv("OPENCODE_PASSWORD")
	resolve := func(r *http.Request) (*url.URL, string, error) {
		if authSvc == nil {
			return upstream, uiPassword, nil
		}
		sessionUser, ok := userFromRequest(r)
		if !ok {
			return nil, "", fmt.Errorf("authentication required")
		}
		if sessionUser.Role == roleAdmin {
			return upstream, uiPassword, nil
		}
		return authSvc.userOpencodeUpstream(r.Context(), sessionUser)
	}
	if upstream != nil {
		capabilities = append(capabilities, "opencode")
		if uiPassword == "" {
			log.Printf("opencode ui proxy: OPENCODE_PASSWORD is empty; upstream auth may fail")
		}
		if uiAddr != "" {
			uiListener, listenErr := net.Listen("tcp", uiAddr)
			if listenErr != nil {
				log.Fatal(fmt.Errorf("opencode ui proxy listen: %w", listenErr))
			}
			uiHandler := opencodeUIHandlerFor(resolve)
			if authSvc != nil {
				// The Desktop UI rides the cockpit session; without a session it
				// must not fall back to a browser prompt.
				uiHandler = authSvc.sessionGate(uiHandler, serviceOpenCode)
			}
			uiServer := &http.Server{
				Handler:           uiHandler,
				ReadHeaderTimeout: 5 * time.Second,
			}
			log.Printf("opencode ui proxy listening on %s", uiAddr)
			go func() {
				if serveErr := uiServer.Serve(uiListener); serveErr != nil && serveErr != http.ErrServerClosed {
					log.Printf("opencode ui proxy stopped: %v", serveErr)
				}
			}()
			opencodeUIURL = "http://" + uiAddr + "/"
			// A deployment frames the UI on its own public origin; a local page
			// keeps the loopback address, so both are advertised.
			opencodeUIPublicURL = publicUIURL
			capabilities = append(capabilities, "opencode-ui")
		}
	} else if uiAddr != "" {
		log.Printf("opencode ui proxy disabled: opencode.baseUrl is empty")
	}
	office, err := loadOfficeConfig(configPath)
	if err != nil {
		log.Fatal(err)
	}
	if office != nil {
		capabilities = append(capabilities, "office")
		if authSvc != nil {
			authSvc.setOfficeUpstream(office.Upstream)
		}
	}
	telemetry, err := loadTelemetryConfig(configPath)
	if err != nil {
		log.Fatal(err)
	}
	if telemetry != nil {
		capabilities = append(capabilities, "telemetry")
	}
	voice, err := loadVoiceConfig(configPath)
	if err != nil {
		log.Fatal(err)
	}
	if voice != nil {
		capabilities = append(capabilities, "voice")
	}
	collaboration, err := loadCollaborationConfig(configPath)
	if err != nil {
		log.Fatal(err)
	}
	var ledger *activityLedger
	if collaboration != nil {
		ledger, err = newActivityLedger(collaboration.Activity.Path, collaboration.Activity.Limit)
		if err != nil {
			log.Fatal(err)
		}
		capabilities = append(capabilities, "collaboration")
	}
	desktop, err := loadDesktopConfig(configPath)
	if err != nil {
		log.Fatal(err)
	}
	var desktopManager *desktopManager
	if desktop != nil {
		desktopManager = newDesktopManager(desktop, ledger)
		capabilities = append(capabilities, "desktop")
	}
	visual, err := loadVisualSeatConfig(configPath)
	if err != nil {
		log.Fatal(err)
	}
	var visualSeatInstance *cdpSeat
	if visual != nil {
		visualSeatInstance = newCDPSeat(visual)
		capabilities = append(capabilities, "visual")
	}
	tokenize, err := loadTokenizeConfig(configPath)
	if err != nil {
		log.Fatal(err)
	}
	if tokenize != nil {
		capabilities = append(capabilities, "tokenize")
	}
	localAI, err := loadLocalAIConfig(configPath)
	if err != nil {
		log.Fatal(err)
	}
	if localAI != nil {
		capabilities = append(capabilities, "local-ai")
	}
	contextSearch, err := loadContextSearchConfig(configPath)
	if err != nil {
		log.Fatal(err)
	}
	var searchClient *contextSearchClient
	if contextSearch != nil {
		searchClient = newContextSearchClient(*contextSearch)
	}
	if searchClient != nil {
		capabilities = append(capabilities, "retrieval")
	}

	watcher, err := newRepoWatcher(repos)
	if err != nil {
		log.Fatal(err)
	}
	defer watcher.close()

	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", healthHandler)
	// The configured cockpit origin gates unauthenticated WebSocket upgrades;
	// authenticated clients are identified by their session instead.
	trustedOrigin := ""
	if authCfg != nil {
		trustedOrigin = authCfg.TrustedOrigin
	}

	if authSvc != nil {
		mux.HandleFunc("POST /api/auth/login", authSvc.loginHandler)
		mux.HandleFunc("POST /api/auth/logout", authSvc.logoutHandler)
		mux.HandleFunc("GET /api/auth/me", authSvc.meHandler)
		mux.HandleFunc("GET /api/auth/whoami", authSvc.whoamiHandler)
		mux.Handle("GET /api/auth/admin", authSvc.adminOnly(http.HandlerFunc(authSvc.adminCheckHandler)))
		mux.HandleFunc("POST /api/auth/ws-ticket", authSvc.wsTicketHandler)
		mux.HandleFunc("POST /api/auth/totp/setup", authSvc.totpSetupHandler)
		mux.HandleFunc("POST /api/auth/totp/enable", authSvc.totpEnableHandler)
		mux.HandleFunc("POST /api/auth/totp/disable", authSvc.totpDisableHandler)
		mux.HandleFunc("POST /api/auth/sso-ticket", authSvc.ssoTicketHandler)
		mux.HandleFunc("GET /sso", authSvc.ssoHandler)
		mux.HandleFunc("POST /api/auth/password", authSvc.changePasswordHandler)
		mux.Handle("GET /api/admin/users", authSvc.adminOnly(http.HandlerFunc(authSvc.adminUsersHandler)))
		mux.Handle("POST /api/admin/users", authSvc.adminOnly(http.HandlerFunc(authSvc.adminUsersHandler)))
		mux.Handle("POST /api/admin/users/{id}/{action}", authSvc.adminOnly(http.HandlerFunc(authSvc.adminUserActionHandler)))
		mux.Handle("POST /api/admin/users/{id}/services/{service}/{action}", authSvc.adminOnly(http.HandlerFunc(authSvc.adminUserServiceHandler)))
		mux.Handle("GET /api/admin/audit", authSvc.adminOnly(http.HandlerFunc(authSvc.adminAuditHandler)))

		mux.HandleFunc("GET /ws/vm/{id}", authSvc.vmVNCWSHandler(authCfg.TrustedOrigin))

		mux.HandleFunc("GET /api/office/documents", authSvc.officeDocumentsHandler)
		mux.HandleFunc("GET /api/office/token", authSvc.officeTokenHandler)
		mux.HandleFunc("POST /api/office/user-create", authSvc.userOfficeCreateHandler)

		mux.HandleFunc("GET /api/vm/connections", authSvc.vmConnectionsHandler)
		mux.HandleFunc("POST /api/vm/connections", authSvc.vmConnectionsHandler)
		mux.HandleFunc("DELETE /api/vm/connections/{id}", authSvc.vmConnectionDeleteHandler)
		mux.HandleFunc("POST /api/vm/connections/{id}/{action}", authSvc.vmConnectionActionHandler)
		mux.HandleFunc("GET /api/vm/active", authSvc.vmActiveHandler)

		mux.HandleFunc("GET /api/repos", reposHandlerFor(authSvc.reposForRequest))
		mux.HandleFunc("GET /api/repos/{id}/tree", repoTreeHandlerFor(authSvc.reposForRequest))
		mux.HandleFunc("GET /api/repos/{id}/dir", repoDirHandlerFor(authSvc.reposForRequest))
		mux.HandleFunc("GET /api/repos/{id}/graph", graphHandlerFor(authSvc.reposForRequest))
		mux.HandleFunc("GET /api/files/{repo}/{path...}", studioReadHandlerFor(authSvc.reposForRequest))
		mux.HandleFunc("POST /api/files/{repo}/{path...}", studioWriteHandlerFor(authSvc.reposForRequest))
		// Phase 1 keeps live file events and the PTY admin-only until the
		// per-user watcher and host-shell bridge land.
		mux.Handle("GET /ws/files", authSvc.adminOnly(filesWSHandler(watcher, trustedOrigin)))
		mux.HandleFunc("GET /ws/pty", authSvc.ptyWSHandler(authCfg.TrustedOrigin, repos, shellUser))
	} else {
		mux.HandleFunc("GET /api/repos", reposHandler(repos))
		mux.HandleFunc("GET /api/repos/{id}/tree", repoTreeHandler(repos))
		mux.HandleFunc("GET /api/repos/{id}/dir", repoDirHandler(repos))
		mux.HandleFunc("GET /api/repos/{id}/graph", graphHandler(repos))
		mux.HandleFunc("GET /api/files/{repo}/{path...}", studioReadHandler(repos))
		mux.HandleFunc("POST /api/files/{repo}/{path...}", studioWriteHandler(repos))
		mux.HandleFunc("GET /ws/files", filesWSHandler(watcher, trustedOrigin))
		mux.HandleFunc("GET /ws/pty", ptyWSHandler(repos, shellUser))
	}

	if telemetry != nil {
		if authSvc != nil {
			mux.Handle("GET /ws/telemetry", authSvc.adminOnly(telemetryWSHandler(telemetry, trustedOrigin)))
		} else {
			mux.HandleFunc("GET /ws/telemetry", telemetryWSHandler(telemetry, trustedOrigin))
		}
	}
	if upstream != nil {
		if authSvc != nil {
			mux.Handle("/opencode/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				// The upstream agent needs neither the RLS session cookie nor
				// any credential the browser or nginx supplied: the handler
				// injects the right per-user Basic auth itself.
				r.Header.Del("Cookie")
				r.Header.Del("Authorization")
				opencodeHandlerFor(resolve).ServeHTTP(w, r)
			}))
		} else {
			mux.Handle("/opencode/", opencodeHandler(upstream))
		}
	}
	if voice != nil {
		mux.HandleFunc("POST /api/voice/synthesize", voiceSynthesizeHandler(voice, nil))
	}
	if office != nil {
		writer := pythonDocWriter{settings: office}
		if authSvc != nil {
			mux.Handle("POST /api/office/create", authSvc.adminOnly(officeHandler(writer, "create", ledger)))
			mux.Handle("POST /api/office/{name}/append", authSvc.adminOnly(officeHandler(writer, "append", ledger)))
		} else {
			mux.HandleFunc("POST /api/office/create", officeHandler(writer, "create", ledger))
			mux.HandleFunc("POST /api/office/{name}/append", officeHandler(writer, "append", ledger))
		}
	}
	if collaboration != nil {
		if authSvc != nil {
			mux.Handle("GET /api/collaboration/seats", authSvc.adminOnly(collaborationSeatsHandler(collaboration)))
			mux.Handle("GET /api/activity", authSvc.adminOnly(activityHandler(ledger)))
		} else {
			mux.HandleFunc("GET /api/collaboration/seats", collaborationSeatsHandler(collaboration))
			mux.HandleFunc("GET /api/activity", activityHandler(ledger))
		}
	}
	if desktopManager != nil {
		desktopRoutes := []struct {
			pattern string
			handler http.Handler
		}{
			{"GET /api/desktop/sandboxes", desktopSandboxesHandler(desktopManager)},
			{"POST /api/desktop/connect", desktopConnectHandler(desktopManager)},
			{"POST /api/desktop/{id}/input", desktopInputHandler(desktopManager)},
			{"POST /api/desktop/{id}/driver", desktopDriverHandler(desktopManager)},
			{"POST /api/desktop/{id}/input-mode", desktopDriverHandler(desktopManager)},
			{"POST /api/desktop/{id}/detach", desktopDetachHandler(desktopManager)},
			{"POST /api/desktop/{id}/snapshot", desktopSnapshotHandler(desktopManager)},
			{"POST /api/desktop/{id}/restore", desktopRestoreHandler(desktopManager)},
			{"GET /ws/desktop/{id}", desktopWSHandler(desktopManager)},
		}
		for _, route := range desktopRoutes {
			if authSvc != nil {
				mux.Handle(route.pattern, authSvc.adminOnly(route.handler))
			} else {
				mux.Handle(route.pattern, route.handler)
			}
		}
	}
	if visualSeatInstance != nil {
		visualRoutes := []struct {
			pattern string
			handler http.Handler
		}{
			{"GET /api/visual/seat", visualSeatHandler(visualSeatInstance)},
			{"GET /api/visual/seat/frame", visualSeatHandler(visualSeatInstance)},
			{"POST /api/visual/seat/attach", visualSeatHandler(visualSeatInstance)},
			{"POST /api/visual/seat/input", visualSeatHandler(visualSeatInstance)},
			{"POST /api/visual/seat/detach", visualSeatHandler(visualSeatInstance)},
		}
		for _, route := range visualRoutes {
			if authSvc != nil {
				mux.Handle(route.pattern, authSvc.adminOnly(route.handler))
			} else {
				mux.Handle(route.pattern, route.handler)
			}
		}
	}
	if tokenize != nil {
		mux.HandleFunc("POST /api/tokenize", tokenizeHandler(tokenize))
	}
	if localAI != nil {
		localAIClient := localAIClient()
		if authSvc != nil {
			mux.Handle("GET /local-ai/status", authSvc.adminOnly(http.HandlerFunc(localAIStatusHandler(localAI, localAIClient))))
			mux.Handle("POST /local-ai/chat", authSvc.adminOnly(http.HandlerFunc(localAIChatHandler(localAI, localAIClient))))
			mux.Handle("POST /local-ai/chat/stream", authSvc.adminOnly(http.HandlerFunc(localAIChatStreamHandler(localAI, localAIClient, repos, searchClient))))
			mux.Handle("POST /local-ai/models/download", authSvc.adminOnly(http.HandlerFunc(localAIDownloadHandler(localAI, localAIClient))))
			mux.Handle("POST /local-ai/models/load", authSvc.adminOnly(http.HandlerFunc(localAILoadHandler(localAI, localAIClient))))
			mux.Handle("DELETE /local-ai/models/{modelId}", authSvc.adminOnly(http.HandlerFunc(localAIDeleteHandler(localAI, localAIClient))))
			mux.Handle("POST /local-ai/self-test", authSvc.adminOnly(http.HandlerFunc(localAISelfTestHandler(localAI, localAIClient))))
		} else {
			mux.HandleFunc("GET /local-ai/status", localAIStatusHandler(localAI, localAIClient))
			mux.HandleFunc("POST /local-ai/chat", localAIChatHandler(localAI, localAIClient))
			mux.HandleFunc("POST /local-ai/chat/stream", localAIChatStreamHandler(localAI, localAIClient, repos, searchClient))
			mux.HandleFunc("POST /local-ai/models/download", localAIDownloadHandler(localAI, localAIClient))
			mux.HandleFunc("POST /local-ai/models/load", localAILoadHandler(localAI, localAIClient))
			mux.HandleFunc("DELETE /local-ai/models/{modelId}", localAIDeleteHandler(localAI, localAIClient))
			mux.HandleFunc("POST /local-ai/self-test", localAISelfTestHandler(localAI, localAIClient))
		}
	}
	if searchClient != nil {
		contextRoutes := []struct {
			pattern string
			handler http.Handler
		}{
			{"GET /api/context/health", contextHealthHandler(searchClient)},
			{"GET /api/context/search", contextSearchHandler(searchClient, repos)},
			{"POST /api/context/search", contextSearchHandler(searchClient, repos)},
			{"POST /api/context/prefix", contextPrefixHandler(repos)},
		}
		for _, route := range contextRoutes {
			if authSvc != nil {
				mux.Handle(route.pattern, authSvc.adminOnly(route.handler))
			} else {
				mux.Handle(route.pattern, route.handler)
			}
		}
	}

	var handler http.Handler = mux
	if authSvc != nil {
		handler = withAuthCORS(authSvc.protect(mux), authCfg.TrustedOrigin)
	} else {
		handler = withLoopbackCORS(mux)
	}

	server := &http.Server{
		Addr:              addr,
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
	}
	log.Printf("rls daemon %s listening on %s (%d repos, %d telemetry nodes, auth=%s)", version, addr, len(repos), len(telemetryNodes(telemetry)), authModeLabel(authCfg))
	if err := server.ListenAndServe(); err != nil {
		log.Fatal(fmt.Errorf("daemon stopped: %w", err))
	}
}

func authModeLabel(cfg *AuthConfig) string {
	if cfg == nil {
		return authModeNone
	}
	return cfg.Mode
}
