import { mdiDatabase, mdiRefresh } from "@mdi/js";
import type { CSSResultGroup, PropertyValues } from "lit";
import { css, html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators";
import memoizeOne from "memoize-one";
import { formatShortDateTime } from "../../../common/datetime/format_date_time";
import { computeDomain } from "../../../common/entity/compute_domain";
import { computeStateName } from "../../../common/entity/compute_state_name";
import "../../../components/ha-alert";
import "../../../components/ha-button";
import "../../../components/ha-card";
import "../../../components/ha-icon-button";
import "../../../components/ha-spinner";
import "../../../components/ha-switch";
import type { HaSwitch } from "../../../components/ha-switch";
import {
  getEntityDiskUsage,
  getEntityExclusions,
  updateEntityExclusions,
  type EntityDiskUsage,
} from "../../../data/recorder";
import { showConfirmationDialog } from "../../../dialogs/generic/show-dialog-box";
import "../../../layouts/hass-subpage";
import type { HomeAssistant, Route } from "../../../types";
import { bytesToString } from "../../../util/bytes-to-string";
import { showToast } from "../../../util/toast";

// Normalized exclusion entry for internal use
interface ExclusionEntry {
  entity_id: string;
  source: "yaml" | "storage";
}

interface EntityUsageRow extends EntityDiskUsage {
  name: string;
  domain: string;
  excluded: boolean;
  exclusion_source?: "yaml" | "storage";
}

@customElement("ha-config-database")
export class HaConfigDatabase extends LitElement {
  @property({ attribute: false }) public hass!: HomeAssistant;

  @property({ type: Boolean }) public narrow = false;

  @property({ attribute: "is-wide", type: Boolean }) public isWide = false;

  @property({ attribute: false }) public route!: Route;

  @state() private _loading = true;

  @state() private _error?: string;

  @state() private _entityUsage: EntityDiskUsage[] = [];

  @state() private _totalBytes = 0;

  @state() private _exclusions: ExclusionEntry[] = [];

  @state() private _updatingExclusion?: string;

  @state() private _lastUpdated?: Date;

  protected firstUpdated(_changedProperties: PropertyValues): void {
    super.firstUpdated(_changedProperties);
    this._loadData();
  }

  private _getEntityRows = memoizeOne(
    (
      entityUsage: EntityDiskUsage[],
      exclusions: ExclusionEntry[],
      states: HomeAssistant["states"]
    ): EntityUsageRow[] => {
      const exclusionMap = new Map(
        exclusions.map((e) => [e.entity_id, e.source])
      );

      return entityUsage.map((usage) => {
        const entity = states[usage.entity_id];
        const exclusionSource = exclusionMap.get(usage.entity_id);

        return {
          ...usage,
          name: entity ? computeStateName(entity) : usage.entity_id,
          domain: computeDomain(usage.entity_id),
          excluded: exclusionSource !== undefined,
          exclusion_source: exclusionSource,
        };
      });
    }
  );

  protected render() {
    const rows = this._getEntityRows(
      this._entityUsage,
      this._exclusions,
      this.hass.states
    );

    return html`
      <hass-subpage
        .hass=${this.hass}
        .narrow=${this.narrow}
        back-path="/config/system"
        .header=${this.hass.localize("ui.panel.config.database.caption")}
      >
        <ha-icon-button
          slot="toolbar-icon"
          .path=${mdiRefresh}
          .label=${this.hass.localize("ui.common.refresh")}
          @click=${this._loadData}
          .disabled=${this._loading}
        ></ha-icon-button>

        <div class="content">
          ${this._error
            ? html`<ha-alert alert-type="error">${this._error}</ha-alert>`
            : nothing}

          <ha-card outlined>
            <div class="card-header">
              <ha-svg-icon .path=${mdiDatabase}></ha-svg-icon>
              <span>
                ${this.hass.localize("ui.panel.config.database.entity_usage")}
              </span>
            </div>
            <div class="card-content">
              <p class="description">
                ${this.hass.localize(
                  "ui.panel.config.database.entity_usage_description"
                )}
              </p>

              ${this._lastUpdated
                ? html`<p class="last-updated">
                    ${this.hass.localize(
                      "ui.panel.config.database.last_updated",
                      {
                        time: formatShortDateTime(
                          this._lastUpdated,
                          this.hass.locale,
                          this.hass.config
                        ),
                      }
                    )}
                  </p>`
                : nothing}
              ${this._loading
                ? html`<div class="loading">
                    <ha-spinner></ha-spinner>
                    <p>
                      ${this.hass.localize(
                        "ui.panel.config.database.loading_usage"
                      )}
                    </p>
                  </div>`
                : rows.length === 0
                  ? html`<p class="no-data">
                      ${this.hass.localize(
                        "ui.panel.config.database.no_entities"
                      )}
                    </p>`
                  : html`
                      <div class="summary">
                        <span class="total">
                          ${this.hass.localize(
                            "ui.panel.config.database.total_usage",
                            {
                              size: bytesToString(this._totalBytes),
                              count: rows.length,
                            }
                          )}
                        </span>
                      </div>

                      <div class="table-container">
                        <table>
                          <thead>
                            <tr>
                              <th class="entity-col">
                                ${this.hass.localize(
                                  "ui.panel.config.database.column_entity"
                                )}
                              </th>
                              <th class="states-col">
                                ${this.hass.localize(
                                  "ui.panel.config.database.column_states"
                                )}
                              </th>
                              <th class="size-col">
                                ${this.hass.localize(
                                  "ui.panel.config.database.column_size"
                                )}
                              </th>
                              <th class="exclude-col">
                                ${this.hass.localize(
                                  "ui.panel.config.database.column_recording"
                                )}
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            ${rows.map((row) => this._renderRow(row))}
                          </tbody>
                        </table>
                      </div>
                    `}
            </div>
          </ha-card>

          <ha-alert alert-type="info">
            ${this.hass.localize("ui.panel.config.database.exclusion_info")}
          </ha-alert>
        </div>
      </hass-subpage>
    `;
  }

  private _renderRow(row: EntityUsageRow) {
    const isYamlExcluded = row.exclusion_source === "yaml";
    const isUpdating = this._updatingExclusion === row.entity_id;

    return html`
      <tr class=${row.excluded ? "excluded" : ""}>
        <td class="entity-col">
          <div class="entity-info">
            <span class="entity-name">${row.name}</span>
            <span class="entity-id">${row.entity_id}</span>
          </div>
        </td>
        <td class="states-col">${row.state_count.toLocaleString()}</td>
        <td class="size-col">${bytesToString(row.estimated_bytes)}</td>
        <td class="exclude-col">
          ${isUpdating
            ? html`<ha-spinner size="small"></ha-spinner>`
            : html`
                <ha-switch
                  .checked=${!row.excluded}
                  .disabled=${isYamlExcluded}
                  .entityId=${row.entity_id}
                  .excluded=${row.excluded}
                  @change=${this._toggleExclusion}
                  .title=${isYamlExcluded
                    ? this.hass.localize(
                        "ui.panel.config.database.yaml_exclusion"
                      )
                    : row.excluded
                      ? this.hass.localize(
                          "ui.panel.config.database.enable_recording"
                        )
                      : this.hass.localize(
                          "ui.panel.config.database.disable_recording"
                        )}
                ></ha-switch>
              `}
        </td>
      </tr>
    `;
  }

  private async _loadData() {
    this._loading = true;
    this._error = undefined;

    try {
      const [usageData, exclusionsResponse] = await Promise.all([
        getEntityDiskUsage(this.hass),
        getEntityExclusions(this.hass),
      ]);

      // usageData is an array directly from the backend
      this._entityUsage = usageData;
      this._totalBytes = usageData.reduce(
        (sum, entity) => sum + entity.estimated_bytes,
        0
      );

      // Transform exclusions response to our internal format
      // exclusions: Record<entity_id, "yaml"> for YAML-based exclusions
      // storage_exclusions: string[] for UI-based exclusions
      const yamlExclusions: ExclusionEntry[] = Object.keys(
        exclusionsResponse.exclusions
      ).map((entityId) => ({
        entity_id: entityId,
        source: "yaml" as const,
      }));

      const storageExclusions: ExclusionEntry[] =
        exclusionsResponse.storage_exclusions.map((entityId) => ({
          entity_id: entityId,
          source: "storage" as const,
        }));

      this._exclusions = [...yamlExclusions, ...storageExclusions];
      this._lastUpdated = new Date();
    } catch (err: unknown) {
      this._error =
        (err as Error).message ||
        this.hass.localize("ui.panel.config.database.load_error");
    } finally {
      this._loading = false;
    }
  }

  private async _toggleExclusion(ev: Event) {
    const switchEl = ev.target as HaSwitch & {
      entityId: string;
      excluded: boolean;
    };
    const entityId = switchEl.entityId;
    const wasExcluded = switchEl.excluded;
    const nowRecording = switchEl.checked;

    // If turning off recording (excluding), show confirmation
    if (!nowRecording) {
      const confirmed = await showConfirmationDialog(this, {
        title: this.hass.localize(
          "ui.panel.config.database.confirm_exclude_title"
        ),
        text: this.hass.localize(
          "ui.panel.config.database.confirm_exclude_text",
          { entity_id: entityId }
        ),
        confirmText: this.hass.localize(
          "ui.panel.config.database.confirm_exclude"
        ),
        dismissText: this.hass.localize("ui.common.cancel"),
        destructive: true,
      });

      if (!confirmed) {
        // Revert the switch
        switchEl.checked = true;
        return;
      }
    }

    this._updatingExclusion = entityId;

    try {
      if (nowRecording && wasExcluded) {
        // Remove from exclusions (enable recording)
        await updateEntityExclusions(this.hass, undefined, [entityId]);
        this._exclusions = this._exclusions.filter(
          (e) => e.entity_id !== entityId
        );
        showToast(this, {
          message: this.hass.localize(
            "ui.panel.config.database.recording_enabled",
            { entity_id: entityId }
          ),
        });
      } else if (!nowRecording && !wasExcluded) {
        // Add to exclusions (disable recording)
        await updateEntityExclusions(this.hass, [entityId], undefined);
        this._exclusions = [
          ...this._exclusions,
          { entity_id: entityId, source: "storage" },
        ];
        showToast(this, {
          message: this.hass.localize(
            "ui.panel.config.database.recording_disabled",
            { entity_id: entityId }
          ),
        });
      }
    } catch (err: unknown) {
      // Revert the switch on error
      switchEl.checked = !nowRecording;
      showToast(this, {
        message:
          (err as Error).message ||
          this.hass.localize("ui.panel.config.database.update_error"),
      });
    } finally {
      this._updatingExclusion = undefined;
    }
  }

  static styles: CSSResultGroup = css`
    .content {
      padding: 28px 20px 0;
      max-width: 1040px;
      margin: 0 auto;
    }

    ha-card {
      margin-bottom: var(--ha-space-4);
    }

    .card-header {
      display: flex;
      align-items: center;
      gap: var(--ha-space-2);
      padding: var(--ha-space-4);
      font-size: var(--ha-font-size-xl);
      font-weight: var(--ha-font-weight-medium);
    }

    .card-header ha-svg-icon {
      color: var(--primary-color);
    }

    .card-content {
      padding: 0 var(--ha-space-4) var(--ha-space-4);
    }

    .description {
      color: var(--secondary-text-color);
      margin: 0 0 var(--ha-space-4) 0;
    }

    .last-updated {
      color: var(--secondary-text-color);
      font-size: var(--ha-font-size-s);
      margin: 0 0 var(--ha-space-4) 0;
    }

    .loading {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: var(--ha-space-8);
      gap: var(--ha-space-4);
      color: var(--secondary-text-color);
    }

    .no-data {
      text-align: center;
      color: var(--secondary-text-color);
      padding: var(--ha-space-8);
    }

    .summary {
      margin-bottom: var(--ha-space-4);
      padding: var(--ha-space-3);
      background: var(--secondary-background-color);
      border-radius: var(--ha-border-radius);
    }

    .total {
      font-weight: var(--ha-font-weight-medium);
    }

    .table-container {
      overflow-x: auto;
    }

    table {
      width: 100%;
      border-collapse: collapse;
    }

    th {
      text-align: left;
      padding: var(--ha-space-2) var(--ha-space-3);
      border-bottom: 1px solid var(--divider-color);
      font-weight: var(--ha-font-weight-medium);
      color: var(--secondary-text-color);
      font-size: var(--ha-font-size-s);
      text-transform: uppercase;
    }

    td {
      padding: var(--ha-space-3);
      border-bottom: 1px solid var(--divider-color);
      vertical-align: middle;
    }

    tr:last-child td {
      border-bottom: none;
    }

    tr.excluded {
      opacity: 0.6;
    }

    tr.excluded .entity-name {
      text-decoration: line-through;
    }

    .entity-col {
      min-width: 200px;
    }

    .states-col,
    .size-col {
      text-align: right;
      white-space: nowrap;
    }

    .exclude-col {
      text-align: center;
      width: 80px;
    }

    .entity-info {
      display: flex;
      flex-direction: column;
    }

    .entity-name {
      font-weight: var(--ha-font-weight-medium);
    }

    .entity-id {
      font-size: var(--ha-font-size-s);
      color: var(--secondary-text-color);
    }

    ha-alert {
      display: block;
      margin-bottom: var(--ha-space-4);
    }

    ha-spinner[size="small"] {
      --ha-spinner-size: 24px;
    }

    @media (max-width: 600px) {
      .content {
        padding: 16px;
      }

      .states-col,
      .size-col {
        display: none;
      }

      th,
      td {
        padding: var(--ha-space-2);
      }
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "ha-config-database": HaConfigDatabase;
  }
}
