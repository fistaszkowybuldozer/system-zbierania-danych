import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  QueryClient,
  QueryClientProvider,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  getListRecordsQueryKey,
  useListRecords,
  type RecordListResponse,
} from "@workspace/api-client-react";
import { SafeAreaProvider } from "react-native-safe-area-context";

import ScanScreen from "../../app/(tabs)/scan";
import VerifyScreen from "../../app/verify";
import { BrowserOfflineRecordsProvider } from "./OfflineProvider";
import { setAuthTokenGetter, setWorkspaceId } from "@workspace/api-client-react";

type ExpoPickerResult = {
  canceled: boolean;
  assets: {
    uri: string;
    mimeType: string;
    fileName: string;
    width: number;
    height: number;
  }[];
};

declare global {
  interface Window {
    __TASK29_PARAMS?: Record<string, string | string[]>;
    __TASK29_NAVIGATE?: (
      pathname: string,
      params?: Record<string, string | string[]>,
    ) => void;
    __TASK29_PICK_IMAGE?: () => Promise<ExpoPickerResult>;
  }
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, refetchOnWindowFocus: false },
    mutations: { retry: false },
  },
});

// Fixture-only token, held only in this browser process; it is never persisted.
setAuthTokenGetter(() => "task29-browser-fixture-only");
setWorkspaceId(1);

function RecordList({
  recordsQuery,
}: {
  recordsQuery: UseQueryResult<RecordListResponse, Error>;
}) {
  if (recordsQuery.isLoading || !recordsQuery.data) {
    return <p data-testid="task29-list-loading">Loading saved records…</p>;
  }
  if (recordsQuery.isError) {
    return (
      <p role="alert" data-testid="task29-list-error">
        Could not refresh records: {(recordsQuery.error as Error).message}
      </p>
    );
  }

  return (
    <main data-testid="task29-record-list">
      <h1>Saved records</h1>
      {recordsQuery.data.records.length === 0 ? (
        <p>No saved records</p>
      ) : (
        <ul>
          {recordsQuery.data.records.map((record) => (
            <li key={record.id} data-testid={`task29-record-${record.id}`}>
              <strong>{record.title}</strong>
              <p>{record.content}</p>
              <span>{record.source}</span>
              <ul>
                {record.tags.map((tag) => (
                  <li key={tag.id}>{tag.name}</li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

function BrowserHarness() {
  const [route, setRoute] = useState<"scan" | "verify" | "list">("scan");
  const [pickerOpen, setPickerOpen] = useState(false);
  const recordsQuery = useListRecords(undefined, {
    query: {
      queryKey: getListRecordsQueryKey(),
      retry: false,
      refetchOnWindowFocus: false,
    },
  });
  const pendingPickerResult = useRef<
    ((result: ExpoPickerResult) => void) | null
  >(null);

  useEffect(() => {
    window.__TASK29_NAVIGATE = (pathname, params = {}) => {
      window.__TASK29_PARAMS = params;
      setRoute(pathname === "/verify" ? "verify" : "list");
    };
    window.__TASK29_PICK_IMAGE = () =>
      new Promise<ExpoPickerResult>((resolve) => {
        pendingPickerResult.current = resolve;
        setPickerOpen(true);
      });
    return () => {
      delete window.__TASK29_NAVIGATE;
      delete window.__TASK29_PICK_IMAGE;
      delete window.__TASK29_PARAMS;
    };
  }, []);

  const handleGallerySelection = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    if (!file) return;
    const resolve = pendingPickerResult.current;
    if (!resolve) throw new Error("No Expo image-picker request is pending.");

    pendingPickerResult.current = null;
    setPickerOpen(false);
    resolve({
      canceled: false,
      assets: [
        {
          uri: URL.createObjectURL(file),
          mimeType: file.type || "image/jpeg",
          fileName: file.name,
          width: 1,
          height: 1,
        },
      ],
    });
    event.currentTarget.value = "";
  };

  return (
    <div className="browser-harness">
      {pickerOpen && (
        <label className="gallery-picker">
          Browser gallery file (Expo picker boundary)
          <input
            type="file"
            accept="image/*"
            aria-label="Choose an image from the browser gallery"
            data-testid="task29-gallery-file-input"
            onChange={handleGallerySelection}
          />
        </label>
      )}
      {route === "scan" && <ScanScreen />}
      {route === "verify" && <VerifyScreen />}
      {route === "list" && <RecordList recordsQuery={recordsQuery} />}
    </div>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Task 29 browser harness root element is missing.");
createRoot(root).render(
  <QueryClientProvider client={queryClient}>
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 402, height: 874 },
        insets: { top: 0, right: 0, bottom: 0, left: 0 },
      }}
    >
      <BrowserOfflineRecordsProvider>
        <BrowserHarness />
      </BrowserOfflineRecordsProvider>
    </SafeAreaProvider>
  </QueryClientProvider>,
);