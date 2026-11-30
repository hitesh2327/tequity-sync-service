export interface Customer {
  sf_id: string;
  name: string;
  status: string;
  owner: string;
  updated_at: Date;
  sf_occurred_at: Date;
  sync_version: number;
}

export interface Contact {
  sf_id: string;
  full_name: string;
  phone?: string | null;
  email?: string | null;
  city?: string | null;
  owner: string;
  customer_sf_id?: string | null;
  updated_at: Date;
  sf_occurred_at: Date;
  sync_version: number;
}

export interface InboundWebhookPayload {
  eventId: string;
  recordId: string;
  objectType: 'Customer' | 'Contact';
  occurredAt: string; // ISO 8601 UTC
  changedBy: string;
  changedFields: Record<string, any>;
}

export interface PortalEditPayload {
  recordId: string;
  objectType: 'Customer' | 'Contact';
  editedBy: string;
  changedFields: Record<string, any>;
  expectedVersion?: number;
}

export interface FieldHistoryEntry {
  id: number;
  record_id: string;
  record_type: string;
  field_name: string;
  old_value: string | null;
  new_value: string | null;
  changed_by: string;
  source: 'salesforce' | 'portal';
  occurred_at: Date;
  created_at: Date;
}

export interface OutboxItem {
  id: number;
  sf_id: string;
  object_type: 'Customer' | 'Contact';
  payload: Record<string, any>;
  status: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'DEAD';
  retry_count: number;
  next_retry_at: Date;
  created_at: Date;
  sent_at?: Date | null;
}
