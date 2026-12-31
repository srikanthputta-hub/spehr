import { ValueSetLibrary } from "@/components/admin/dictionary/ValueSetLibrary";
import { UsageHistoryPanel } from "@/components/admin/dictionary/UsageHistoryPanel";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

/** The Value Set Library subtab: the library itself, and a log of where and how its value sets are used. */
export function LibraryTabs() {
  return (
    <Tabs defaultValue="library" className="space-y-3">
      <TabsList>
        <TabsTrigger value="library">Library</TabsTrigger>
        <TabsTrigger value="usage" data-testid="usage-history-tab">
          Usage History
        </TabsTrigger>
      </TabsList>
      <TabsContent value="library">
        <ValueSetLibrary />
      </TabsContent>
      <TabsContent value="usage">
        <UsageHistoryPanel />
      </TabsContent>
    </Tabs>
  );
}
