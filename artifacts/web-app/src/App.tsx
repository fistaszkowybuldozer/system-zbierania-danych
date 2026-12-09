import { useEffect, useRef } from "react";
import { ClerkProvider, SignIn, SignUp, Show, useClerk, useAuth } from "@clerk/react";
import { publishableKeyFromHost } from "@clerk/react/internal";
import { shadcn } from "@clerk/themes";
import { Switch, Route, useLocation, Router as WouterRouter, Redirect } from "wouter";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Layout } from "@/components/layout";
import { setAuthTokenGetter } from "@workspace/api-client-react";
import { Loader2 } from "lucide-react";

// Pages
import Home from "@/pages/home";
import Dashboard from "@/pages/dashboard";
import RecordsList from "@/pages/records/index";
import RecordNew from "@/pages/records/new";
import RecordImport from "@/pages/records/import";
import RecordEdit from "@/pages/records/edit";
import ReportsList from "@/pages/reports";
import TagsManage from "@/pages/tags";
import UsersManage from "@/pages/admin/users";
import ObjectTypesAdmin from "@/pages/admin/object-types";
import WorkflowsAdmin from "@/pages/admin/workflows";
import NotFound from "@/pages/not-found";
import NotificationSettings from "@/pages/notification-settings";
import WorkspacesManage from "@/pages/workspaces";
import CasesPage from "@/pages/cases";
import MyTasksPage from "@/pages/my-tasks";
import { WorkspaceProvider, useWorkspace } from "@/lib/workspace-context";

const queryClient = new QueryClient();

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

const clerkPubKey = publishableKeyFromHost(
  window.location.hostname,
  import.meta.env.VITE_CLERK_PUBLISHABLE_KEY,
);

const clerkProxyUrl = import.meta.env.VITE_CLERK_PROXY_URL;

function stripBase(path: string): string {
  return basePath && path.startsWith(basePath)
    ? path.slice(basePath.length) || "/"
    : path;
}

if (!clerkPubKey) {
  throw new Error("Missing VITE_CLERK_PUBLISHABLE_KEY in .env file");
}

const clerkAppearance = {
  theme: shadcn,
  cssLayerName: "clerk",
  options: {
    logoPlacement: "inside" as const,
    logoLinkUrl: basePath || "/",
    logoImageUrl: `${window.location.origin}${basePath}/logo.svg`,
  },
  variables: {
    colorPrimary: "hsl(212, 100%, 48%)",
    colorForeground: "hsl(222, 47%, 11%)",
    colorMutedForeground: "hsl(215.4, 16.3%, 46.9%)",
    colorDanger: "hsl(0, 84.2%, 60.2%)",
    colorBackground: "hsl(0, 0%, 100%)",
    colorInput: "hsl(0, 0%, 100%)",
    colorInputForeground: "hsl(222, 47%, 11%)",
    colorNeutral: "hsl(214, 32%, 91%)",
    fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif",
    borderRadius: "0.25rem",
  },
  elements: {
    rootBox: "w-full flex justify-center",
    cardBox: "bg-white rounded-2xl w-[440px] max-w-full overflow-hidden border border-border shadow-sm",
    card: "!shadow-none !border-0 !bg-transparent !rounded-none",
    footer: "!shadow-none !border-0 !bg-transparent !rounded-none",
    headerTitle: "text-foreground font-semibold text-xl",
    headerSubtitle: "text-muted-foreground",
    socialButtonsBlockButtonText: "text-foreground font-medium",
    formFieldLabel: "text-foreground font-medium",
    footerActionLink: "text-primary font-medium hover:text-primary/90",
    footerActionText: "text-muted-foreground",
    dividerText: "text-muted-foreground",
    identityPreviewEditButton: "text-primary",
    formFieldSuccessText: "text-green-600",
    alertText: "text-destructive",
    logoBox: "h-10 mb-4",
    logoImage: "h-10 object-contain",
    socialButtonsBlockButton: "border-border hover:bg-muted/50",
    formButtonPrimary: "bg-primary text-primary-foreground hover:bg-primary/90 font-medium",
    formFieldInput: "border-border focus:border-ring focus:ring-1 focus:ring-ring text-foreground bg-background",
    footerAction: "",
    dividerLine: "bg-border",
    alert: "border-destructive/20 bg-destructive/10 text-destructive",
    otpCodeFieldInput: "border-border focus:border-ring focus:ring-1 focus:ring-ring text-foreground bg-background",
    formFieldRow: "mb-4",
    main: "gap-4",
  },
};

function SignInPage() {
  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-muted/40 px-4">
      <SignIn routing="path" path={`${basePath}/sign-in`} signUpUrl={`${basePath}/sign-up`} />
    </div>
  );
}

function SignUpPage() {
  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-muted/40 px-4">
      <SignUp routing="path" path={`${basePath}/sign-up`} signInUrl={`${basePath}/sign-in`} />
    </div>
  );
}

function HomeRedirect() {
  return (
    <>
      <Show when="signed-in">
        <Redirect to="/dashboard" />
      </Show>
      <Show when="signed-out">
        <Home />
      </Show>
    </>
  );
}

function ProtectedRoute({ component: Component }: { component: React.ComponentType }) {
  return (
    <>
      <Show when="signed-in">
        <Layout>
          <Component />
        </Layout>
      </Show>
      <Show when="signed-out">
        <Redirect to="/" />
      </Show>
    </>
  );
}

function RoleProtectedRoute({
  component: Component,
  allowedRoles,
}: {
  component: React.ComponentType;
  allowedRoles: string[];
}) {
  const { role, status } = useWorkspace();

  return (
    <>
      <Show when="signed-in">
        <Layout>
          {status === "loading" ? (
            <div className="flex justify-center py-10">
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            </div>
          ) : role && allowedRoles.includes(role) ? (
            <Component />
          ) : (
            <Redirect to="/dashboard" />
          )}
        </Layout>
      </Show>
      <Show when="signed-out">
        <Redirect to="/" />
      </Show>
    </>
  );
}

function GlobalAdminRoute({ component: Component }: { component: React.ComponentType }) {
  const ws = useWorkspace();
  return (
    <>
      <Show when="signed-in">
        <Layout>
          {ws.status === "loading" ? (
            <div className="flex justify-center py-10">
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            </div>
          ) : ws.globalAdministrator ? (
            <Component />
          ) : (
            <Redirect to="/dashboard" />
          )}
        </Layout>
      </Show>
      <Show when="signed-out">
        <Redirect to="/" />
      </Show>
    </>
  );
}

function WorkspaceManagementRoute() {
  return (
    <>
      <Show when="signed-in">
        <Layout requireWorkspace={false}>
          <WorkspacesManage />
        </Layout>
      </Show>
      <Show when="signed-out">
        <Redirect to="/" />
      </Show>
    </>
  );
}

function AccountScopedWorkspaces({ children }: { children: React.ReactNode }) {
  const { userId } = useAuth();
  return <WorkspaceProvider key={userId ?? "signed-out"}>{children}</WorkspaceProvider>;
}

function ClerkQueryClientCacheInvalidator() {
  const { addListener } = useClerk();
  const queryClient = useQueryClient();
  const prevUserIdRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    const unsubscribe = addListener(({ user }) => {
      const userId = user?.id ?? null;
      if (
        prevUserIdRef.current !== undefined &&
        prevUserIdRef.current !== userId
      ) {
        queryClient.clear();
      }
      prevUserIdRef.current = userId;
    });
    return unsubscribe;
  }, [addListener, queryClient]);

  return null;
}

function AuthTokenSetup() {
  const { getToken } = useAuth();

  useEffect(() => {
    setAuthTokenGetter(async () => {
      const token = await getToken();
      return token ?? null;
    });
    return () => {
      setAuthTokenGetter(null);
    };
  }, [getToken]);

  return null;
}

function Router() {
  return (
    <Switch>
      <Route path="/" component={HomeRedirect} />
      <Route path="/sign-in/*?" component={SignInPage} />
      <Route path="/sign-up/*?" component={SignUpPage} />
      <Route path="/dashboard">
        <ProtectedRoute component={Dashboard} />
      </Route>
      <Route path="/my-tasks">
        <ProtectedRoute component={MyTasksPage} />
      </Route>
      <Route path="/records/new">
        <RoleProtectedRoute component={RecordNew} allowedRoles={["administrator", "operator"]} />
      </Route>
      <Route path="/records/import">
        <RoleProtectedRoute component={RecordImport} allowedRoles={["administrator", "operator"]} />
      </Route>
      <Route path="/records/:id">
        <ProtectedRoute component={RecordEdit} />
      </Route>
      <Route path="/records">
        <ProtectedRoute component={RecordsList} />
      </Route>
      <Route path="/cases/new">
        <ProtectedRoute component={CasesPage} />
      </Route>
      <Route path="/cases/:id">
        <ProtectedRoute component={CasesPage} />
      </Route>
      <Route path="/cases">
        <ProtectedRoute component={CasesPage} />
      </Route>
      <Route path="/reports">
        <ProtectedRoute component={ReportsList} />
      </Route>
      <Route path="/settings/notifications">
        <ProtectedRoute component={NotificationSettings} />
      </Route>
      <Route path="/tags">
        <RoleProtectedRoute component={TagsManage} allowedRoles={["administrator", "operator"]} />
      </Route>
      <Route path="/admin/object-types">
        <RoleProtectedRoute component={ObjectTypesAdmin} allowedRoles={["administrator"]} />
      </Route>
      <Route path="/admin/workflows">
        <RoleProtectedRoute component={WorkflowsAdmin} allowedRoles={["administrator"]} />
      </Route>
      <Route path="/admin/users">
        <GlobalAdminRoute component={UsersManage} />
      </Route>
      <Route path="/settings/workspaces">
        <WorkspaceManagementRoute />
      </Route>
      <Route>
        <NotFound />
      </Route>
    </Switch>
  );
}

function App() {
  const [, setLocation] = useLocation();

  return (
    <ClerkProvider
      publishableKey={clerkPubKey}
      proxyUrl={clerkProxyUrl}
      appearance={clerkAppearance}
      signInUrl={`${basePath}/sign-in`}
      signUpUrl={`${basePath}/sign-up`}
      localization={{
        signIn: {
          start: {
            title: "Logowanie",
            subtitle: "Zaloguj się do systemu",
          },
        },
        signUp: {
          start: {
            title: "Rejestracja",
            subtitle: "Utwórz konto w systemie",
          },
        },
      }}
      routerPush={(to) => setLocation(stripBase(to))}
      routerReplace={(to) => setLocation(stripBase(to), { replace: true })}
    >
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <AuthTokenSetup />
          <ClerkQueryClientCacheInvalidator />
          <WouterRouter base={basePath}>
            <AccountScopedWorkspaces>
              <Router />
            </AccountScopedWorkspaces>
          </WouterRouter>
          <Toaster />
        </TooltipProvider>
      </QueryClientProvider>
    </ClerkProvider>
  );
}

export default App;
