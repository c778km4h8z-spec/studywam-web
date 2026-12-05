export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.5"
  }
  public: {
    Tables: {
      admin_users: {
        Row: {
          created_at: string
          created_by: string | null
          user_id: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          user_id?: string
        }
        Relationships: []
      }
      app_settings: {
        Row: {
          setting_key: string
          setting_value: Json
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          setting_key: string
          setting_value?: Json
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          setting_key?: string
          setting_value?: Json
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: []
      }
      payment_orders: {
        Row: {
          activated_at: string | null
          activation_code_hash: string | null
          advance_baseline: number | null
          advance_model_unlocked: boolean
          advance_quota_used: number | null
          advance_tier: string | null
          amount_cents: number
          claim_token_hash: string | null
          code_issued_at: string | null
          created_at: string
          currency: string
          expires_at: string
          order_id: string
          payment_kind: string
          plan_key: string | null
          proof_deleted_at: string | null
          proof_path: string | null
          rejection_reason: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          status: string
          submitted_at: string | null
          topup_key: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          activated_at?: string | null
          activation_code_hash?: string | null
          advance_baseline?: number | null
          advance_model_unlocked?: boolean
          advance_quota_used?: number | null
          advance_tier?: string | null
          amount_cents: number
          claim_token_hash?: string | null
          code_issued_at?: string | null
          created_at?: string
          currency?: string
          expires_at?: string
          order_id: string
          payment_kind?: string
          plan_key?: string | null
          proof_deleted_at?: string | null
          proof_path?: string | null
          rejection_reason?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          submitted_at?: string | null
          topup_key?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          activated_at?: string | null
          activation_code_hash?: string | null
          advance_baseline?: number | null
          advance_model_unlocked?: boolean
          advance_quota_used?: number | null
          advance_tier?: string | null
          amount_cents?: number
          claim_token_hash?: string | null
          code_issued_at?: string | null
          created_at?: string
          currency?: string
          expires_at?: string
          order_id?: string
          payment_kind?: string
          plan_key?: string | null
          proof_deleted_at?: string | null
          proof_path?: string | null
          rejection_reason?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          submitted_at?: string | null
          topup_key?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      profiles: {
        Row: {
          created_at: string
          display_name: string | null
          email: string | null
          id: string
          updated_at: string
        }
        Insert: {
          created_at?: string
          display_name?: string | null
          email?: string | null
          id: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          display_name?: string | null
          email?: string | null
          id?: string
          updated_at?: string
        }
        Relationships: []
      }
      study_backup_sync_state: {
        Row: {
          created_at: string
          last_sync_at: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          last_sync_at?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          last_sync_at?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      study_records: {
        Row: {
          created_at: string
          deleted_at: string | null
          id: string
          local_id: string
          payload: Json
          record_type: string
          subject: string | null
          updated_at: string
          user_id: string
        }
        Insert: {
          created_at?: string
          deleted_at?: string | null
          id?: string
          local_id: string
          payload: Json
          record_type: string
          subject?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          deleted_at?: string | null
          id?: string
          local_id?: string
          payload?: Json
          record_type?: string
          subject?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      token_usage_ledger: {
        Row: {
          calculated_credits: number | null
          charged_credits: number | null
          created_at: string
          expires_at: string
          image_tokens: number | null
          image_tokens_reported: boolean
          input_tokens: number | null
          metadata: Json
          model_key: string
          output_tokens: number | null
          provider: string
          provider_completed_at: string | null
          provider_started_at: string | null
          provider_usage_available: boolean
          reasoning_tokens: number | null
          released_credits: number
          reservation_key: string
          reserved_credits: number
          settled_at: string | null
          status: string
          used_topup: boolean
          user_id: string
        }
        Insert: {
          calculated_credits?: number | null
          charged_credits?: number | null
          created_at?: string
          expires_at?: string
          image_tokens?: number | null
          image_tokens_reported?: boolean
          input_tokens?: number | null
          metadata?: Json
          model_key?: string
          output_tokens?: number | null
          provider?: string
          provider_completed_at?: string | null
          provider_started_at?: string | null
          provider_usage_available?: boolean
          reasoning_tokens?: number | null
          released_credits?: number
          reservation_key: string
          reserved_credits: number
          settled_at?: string | null
          status?: string
          used_topup?: boolean
          user_id: string
        }
        Update: {
          calculated_credits?: number | null
          charged_credits?: number | null
          created_at?: string
          expires_at?: string
          image_tokens?: number | null
          image_tokens_reported?: boolean
          input_tokens?: number | null
          metadata?: Json
          model_key?: string
          output_tokens?: number | null
          provider?: string
          provider_completed_at?: string | null
          provider_started_at?: string | null
          provider_usage_available?: boolean
          reasoning_tokens?: number | null
          released_credits?: number
          reservation_key?: string
          reserved_credits?: number
          settled_at?: string | null
          status?: string
          used_topup?: boolean
          user_id?: string
        }
        Relationships: []
      }
      usage_entitlements: {
        Row: {
          activated_at: string | null
          activation_order_id: string | null
          advance_granted_at: string | null
          advance_model_access: boolean
          created_at: string
          free_limit: number
          model_usage: Json
          period_ends_at: string | null
          period_started_at: string | null
          plan_key: string
          quota_limit: number | null
          quota_used: number
          rejected_count: number
          self_cancel_advance_count: number
          subscription_order_id: string | null
          topup_balance: number
          unlocked: boolean
          updated_at: string
          used_count: number
          user_id: string
        }
        Insert: {
          activated_at?: string | null
          activation_order_id?: string | null
          advance_granted_at?: string | null
          advance_model_access?: boolean
          created_at?: string
          free_limit?: number
          model_usage?: Json
          period_ends_at?: string | null
          period_started_at?: string | null
          plan_key?: string
          quota_limit?: number | null
          quota_used?: number
          rejected_count?: number
          self_cancel_advance_count?: number
          subscription_order_id?: string | null
          topup_balance?: number
          unlocked?: boolean
          updated_at?: string
          used_count?: number
          user_id: string
        }
        Update: {
          activated_at?: string | null
          activation_order_id?: string | null
          advance_granted_at?: string | null
          advance_model_access?: boolean
          created_at?: string
          free_limit?: number
          model_usage?: Json
          period_ends_at?: string | null
          period_started_at?: string | null
          plan_key?: string
          quota_limit?: number | null
          quota_used?: number
          rejected_count?: number
          self_cancel_advance_count?: number
          subscription_order_id?: string | null
          topup_balance?: number
          unlocked?: boolean
          updated_at?: string
          used_count?: number
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "usage_entitlements_activation_order_id_fkey"
            columns: ["activation_order_id"]
            isOneToOne: false
            referencedRelation: "payment_orders"
            referencedColumns: ["order_id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      consume_account_usage: {
        Args: { target_user_id: string }
        Returns: {
          access_mode: string
          free_limit: number
          ok: boolean
          remaining: number
          unlocked: boolean
          used_count: number
        }[]
      }
      consume_subscription_usage: {
        Args: {
          requested_model?: string
          target_user_id: string
          usage_weight?: number
        }
        Returns: {
          access_mode: string
          model_allowed: boolean
          model_usage: Json
          ok: boolean
          period_ends_at: string
          plan_key: string
          plan_label: string
          quota_limit: number
          quota_used: number
          reason: string
          remaining: number
          topup_balance: number
          unlocked: boolean
          used_topup: boolean
        }[]
      }
      grant_topup_balance: {
        Args: { target_user_id: string; topup_amount: number }
        Returns: number
      }
      mark_deepseek_provider_started: {
        Args: {
          p_reservation_key: string
          p_target_user_id: string
        }
        Returns: {
          ok: boolean
          reason: string | null
          reservation_key: string
          status: string
        }[]
      }
      record_deepseek_provider_usage: {
        Args: {
          p_calculated_credits: number
          p_image_tokens: number
          p_image_tokens_reported?: boolean
          p_input_tokens: number
          p_output_tokens: number
          p_provider_usage_available?: boolean
          p_reasoning_tokens: number
          p_reservation_key: string
          p_target_user_id: string
        }
        Returns: {
          ok: boolean
          reason: string | null
          reservation_key: string
          status: string
        }[]
      }
      reconcile_pending_deepseek_usage: {
        Args: {
          p_limit?: number
          p_target_user_id: string
        }
        Returns: number
      }
      refund_subscription_usage: {
        Args: {
          refund_to_topup?: boolean
          requested_model?: string
          target_user_id: string
          usage_weight?: number
        }
        Returns: undefined
      }
      release_expired_deepseek_reservations: {
        Args: { target_user_id: string }
        Returns: number
      }
      reserve_deepseek_token_usage: {
        Args: {
          p_requested_model?: string
          p_reserved_credits?: number
          p_reservation_key: string
          p_target_user_id: string
        }
        Returns: {
          access_mode: string
          model_allowed: boolean
          model_usage: Json
          ok: boolean
          period_ends_at: string | null
          plan_key: string
          plan_label: string
          quota_limit: number | null
          quota_used: number
          reason: string | null
          remaining: number | null
          reservation_key: string
          reserved_credits: number
          topup_balance: number
          unlocked: boolean
          used_topup: boolean
        }[]
      }
      settle_deepseek_token_usage: {
        Args: {
          p_charged_credits: number
          p_image_tokens: number
          p_image_tokens_reported?: boolean
          p_input_tokens: number
          p_output_tokens: number
          p_provider_usage_available?: boolean
          p_reasoning_tokens: number
          p_reservation_key: string
          p_target_user_id: string
        }
        Returns: {
          charged_credits: number
          model_usage: Json
          ok: boolean
          quota_used: number
          reason: string | null
          released_credits: number
          reservation_key: string
          reserved_credits: number
          status: string
          topup_balance: number
          used_count: number
          used_topup: boolean
        }[]
      }
      release_deepseek_token_usage: {
        Args: {
          p_release_reason?: string
          p_reservation_key: string
          p_target_user_id: string
        }
        Returns: {
          model_usage: Json
          ok: boolean
          quota_used: number
          reason: string | null
          released_credits: number
          reservation_key: string
          status: string
          topup_balance: number
          used_count: number
          used_topup: boolean
        }[]
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
