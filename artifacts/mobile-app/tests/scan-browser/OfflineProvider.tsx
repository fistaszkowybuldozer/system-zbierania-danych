import React, { createContext, useContext } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  createRecord,
  getListRecordsQueryKey,
  getListTagsQueryKey,
  useListTags,
} from "@workspace/api-client-react";

type BrowserOfflineState = {
  tags: { id: number; name: string; color: string }[];
  ready: boolean;
  storageError: string | null;
  isOnline: boolean;
  tagsError: boolean;
  tagsLoading: boolean;
  retryTags(): Promise<void>;
  enqueue: (data: {
    title: string;
    content?: string;
    source?: "mobile" | "web_form" | "api";
    tagIds?: number[];
  }) => Promise<void>;
};

const BrowserOfflineContext = createContext<BrowserOfflineState | null>(null);
let saveSequence = 0;

/**
 * Test-only boundary for the native offline queue/auth integration.
 *
 * The tag query, record POST and list invalidation remain the generated
 * production API client and TanStack Query hooks.
 */
export function BrowserOfflineRecordsProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const queryClient = useQueryClient();
  const tagsQuery = useListTags({
    query: { queryKey: getListTagsQueryKey(), retry: false },
  });
  const value: BrowserOfflineState = {
    tags: tagsQuery.data ?? [],
    ready: true,
    storageError: null,
    isOnline: true,
    tagsError: tagsQuery.isError,
    tagsLoading: tagsQuery.isFetching,
    retryTags: async () => { await tagsQuery.refetch(); },
    enqueue: async (data) => {
      saveSequence += 1;
      await createRecord(data, {
        headers: { "Idempotency-Key": `task29-browser-save-${saveSequence}` },
      });
      await queryClient.invalidateQueries({
        queryKey: getListRecordsQueryKey(),
      });
    },
  };

  return (
    <BrowserOfflineContext.Provider value={value}>
      {children}
    </BrowserOfflineContext.Provider>
  );
}

export function useOfflineRecords() {
  const value = useContext(BrowserOfflineContext);
  if (!value) throw new Error("Browser offline-provider adapter is missing.");
  return value;
}