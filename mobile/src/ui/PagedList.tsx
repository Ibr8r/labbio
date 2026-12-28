import { useInfiniteQuery } from "@tanstack/react-query";
import { useMemo, type ReactElement } from "react";
import { FlatList, RefreshControl } from "react-native";
import { Failed, Loading } from "./kit";
import { useTheme } from "./theme";

export const PAGE = 20;
type Page<R> = { items: R[]; total: number; page: number };

/** A server list that loads more while scrolling. */
export function PagedList<R extends { id: string }>({ name, load, header, empty, row }: { name: string[]; load: (page: number) => Promise<Page<R>>; header?: ReactElement; empty: ReactElement; row: (r: R) => ReactElement }) {
  const { c } = useTheme();
  const q = useInfiniteQuery({ queryKey: name, queryFn: ({ pageParam }) => load(pageParam), initialPageParam: 1, getNextPageParam: (last: Page<R>) => (last.page * PAGE < last.total ? last.page + 1 : undefined) });
  // a row that moved between pages while loading is shown once
  const rows = useMemo(() => [...new Map((q.data?.pages ?? []).flatMap((p) => p.items).map((r) => [r.id, r])).values()], [q.data]);
  return (
    <FlatList
      data={rows}
      keyExtractor={(r) => r.id}
      contentContainerStyle={{ padding: 16, gap: 10, flexGrow: 1 }}
      refreshControl={<RefreshControl refreshing={q.isRefetching && !q.isFetchingNextPage} onRefresh={() => void q.refetch()} tintColor={c.primary} />}
      onEndReached={() => { if (q.hasNextPage && !q.isFetchingNextPage) void q.fetchNextPage(); }}
      ListHeaderComponent={header}
      ListEmptyComponent={q.isLoading ? <Loading /> : q.error ? <Failed error={q.error} retry={() => void q.refetch()} /> : empty}
      ListFooterComponent={q.isFetchingNextPage ? <Loading /> : undefined}
      renderItem={({ item }) => row(item)}
    />
  );
}
