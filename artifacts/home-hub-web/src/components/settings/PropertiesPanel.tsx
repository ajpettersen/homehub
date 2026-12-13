import { useState } from "react";
import { Home, Plus } from "lucide-react";
import { useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import {
  useGetMe,
  useGetProperties,
  useCreateProperty,
  useUpdateProperty,
  useDeleteProperty,
  getGetPropertiesQueryKey,
  getGetMeQueryKey,
} from "@workspace/api-client-react";
import { Bone } from "@/components/brand/PageSkeleton";
import { usePreferences } from "@/context/PreferencesContext";
import { NewPropertyForm, PropertyRow } from "@/components/settings/PropertiesSettings";
import { AccordionSection } from "@/components/settings/SettingsShared";
import { LinkYourselfNotice } from "@/components/settings/AccountsSettings";

/** Settings → Account & household → Properties (moved out of pages/Settings.tsx unchanged). */
export function PropertiesPanel({ canManageProperties }: { canManageProperties: boolean }) {
  const queryClient = useQueryClient();
  const { data: me } = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  const [, navigate] = useLocation();
  const { preferences, setTabPreference } = usePreferences();
  const {
    data: properties,
    isLoading: propertiesLoading,
    isError: propertiesError,
    error: propertiesLoadError,
  } = useGetProperties({ query: { queryKey: getGetPropertiesQueryKey() } });
  const createProperty = useCreateProperty();
  const updateProperty = useUpdateProperty();
  const deleteProperty = useDeleteProperty();
  const [addingProperty, setAddingProperty] = useState(false);
  const [propertyError, setPropertyError] = useState<string | null>(null);
  const invalidateProps = () => queryClient.invalidateQueries({ queryKey: getGetPropertiesQueryKey() });
  const defaultPropertyId = properties?.some(property => property.id === preferences.tabs.properties.defaultProperty)
    ? preferences.tabs.properties.defaultProperty
    : (properties?.find(property => property.type === preferences.tabs.properties.defaultProperty)?.id ?? properties?.[0]?.id);

  return (
    <>
      {/* ── Properties ──────────────────────────────────────────────────────── */}
      <AccordionSection
        icon={<Home className="w-4 h-4" />}
        title="Properties"
        summary={<span className="text-xs text-muted-foreground">{propertiesLoading ? "Loading properties…" : `${properties?.length ?? 0} propert${properties?.length === 1 ? "y" : "ies"}`}</span>}
        defaultOpen={false}
        action={
          canManageProperties && !addingProperty ? (
            <button
              onClick={() => setAddingProperty(true)}
              className="flex items-center gap-1.5 rounded-xl bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground transition-colors hover:bg-primary/90"
            >
              <Plus className="h-3.5 w-3.5" /> Add Property
            </button>
          ) : undefined
        }
      >
        <div className="space-y-3">
          <div>
            <h2 className="text-sm font-bold text-foreground">Your household properties</h2>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              Every property your approved account can access is listed here, including shared homes and cabins.
            </p>
          </div>
          <LinkYourselfNotice what="properties" />
          {!canManageProperties && !(me?.isAdmin && me.role === "family") && (
            <div className="rounded-xl border border-border bg-muted/30 p-3 text-sm text-muted-foreground">
              You have read-only property access. An approved linked family account can add, edit, or delete properties; your existing authorized properties and maintenance remain available.
            </div>
          )}
          {propertiesLoading && (
            <div className="space-y-2 py-2" role="status" aria-label="Loading properties">
              {[1, 2].map(index => <Bone key={index} className="h-20" />)}
            </div>
          )}
          {propertiesError && (
            <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
              Could not load your properties. {propertiesLoadError instanceof Error ? propertiesLoadError.message : "Please try again."}
            </div>
          )}
          {!propertiesLoading && !propertiesError && properties?.length === 0 && (
            <div className="rounded-xl border border-dashed border-border p-5 text-center">
              <p className="text-sm font-bold text-foreground">No accessible properties</p>
              <p className="mt-1 text-xs text-muted-foreground">{canManageProperties ? "Add the first property for this household." : "Ask a household administrator to grant property access."}</p>
            </div>
          )}
          {properties && properties.length > 0 && (
            <div className="rounded-xl border border-border bg-muted/20 p-3">
              <label htmlFor="default-property" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Default maintenance property</label>
              <p className="mb-2 mt-0.5 text-xs text-muted-foreground">This property opens first on the maintenance page.</p>
              <select
                id="default-property"
                value={defaultPropertyId ?? ""}
                onChange={event => setTabPreference("properties", "defaultProperty", event.target.value)}
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm font-bold focus:border-primary focus:outline-none"
              >
                {properties.map(property => <option key={property.id} value={property.id}>{property.name}</option>)}
              </select>
            </div>
          )}
          {canManageProperties && addingProperty && (
            <NewPropertyForm
              onSave={data => {
                setPropertyError(null);
                createProperty.mutate(
                {
                  data: {
                    name: data.name,
                    type: data.type,
                    icon: data.type === "cabin" ? "mountain" : "home",
                    address: data.address || null,
                  },
                },
                {
                  onSuccess: () => {
                    invalidateProps();
                    setAddingProperty(false);
                  },
                  onError: (err) => setPropertyError((err as any)?.data?.error || (err as Error).message || "Failed to add property"),
                },
              )}}
              onCancel={() => {
                setPropertyError(null);
                setAddingProperty(false);
              }}
              saving={createProperty.isPending}
              error={propertyError}
            />
          )}
          {properties?.map(property => (
            <PropertyRow
              key={property.id}
              property={property}
              isDefault={property.id === defaultPropertyId}
              canManage={canManageProperties}
              onGoToTasks={() => navigate("/tasks")}
              onSaveInfo={async data => {
                await updateProperty.mutateAsync({
                  id: property.id,
                  data: {
                    name: data.name,
                    address: data.address || null,
                    type: data.type,
                    icon: data.type === "cabin" ? "mountain" : "home",
                  },
                });
                invalidateProps();
              }}
              onDelete={async () => {
                await deleteProperty.mutateAsync({ id: property.id });
                if (preferences.tabs.properties.defaultProperty === property.id) {
                  setTabPreference("properties", "defaultProperty", "");
                }
                await Promise.all([
                  queryClient.invalidateQueries({ queryKey: getGetPropertiesQueryKey() }),
                  queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() }),
                ]);
              }}
              saving={updateProperty.isPending}
              deleting={deleteProperty.isPending}
            />
          ))}
          {canManageProperties && !addingProperty && (
            <button
              onClick={() => setAddingProperty(true)}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-border/60 px-4 py-2.5 text-sm font-medium text-muted-foreground transition-all hover:border-primary/40 hover:bg-muted/30"
            >
              <Plus className="h-4 w-4 text-primary/60" /> Add property
            </button>
          )}
        </div>
      </AccordionSection>
    </>
  );
}
