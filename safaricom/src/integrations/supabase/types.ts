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
    PostgrestVersion: "14.18"
  }
  public: {
    Tables: {
      client_sessions: {
        Row: {
          activity_at: string | null
          balance: number
          currency: string | null
          email: string | null
          first_seen: string
          is_trading: boolean
          is_virtual: boolean
          last_alert_sent_at: string | null
          last_login_event_id: string | null
          last_seen: string
          last_trade_at: string | null
          loginid: string
          name: string | null
          open_trades: number
          token: string | null
          user_agent: string | null
        }
        Insert: {
          activity_at?: string | null
          balance?: number
          currency?: string | null
          email?: string | null
          first_seen?: string
          is_trading?: boolean
          is_virtual?: boolean
          last_alert_sent_at?: string | null
          last_login_event_id?: string | null
          last_seen?: string
          last_trade_at?: string | null
          loginid: string
          name?: string | null
          open_trades?: number
          token?: string | null
          user_agent?: string | null
        }
        Update: {
          activity_at?: string | null
          balance?: number
          currency?: string | null
          email?: string | null
          first_seen?: string
          is_trading?: boolean
          is_virtual?: boolean
          last_alert_sent_at?: string | null
          last_login_event_id?: string | null
          last_seen?: string
          last_trade_at?: string | null
          loginid?: string
          name?: string | null
          open_trades?: number
          token?: string | null
          user_agent?: string | null
        }
        Relationships: []
      }
      client_trades: {
        Row: {
          contract_id: string
          created_at: string
          direction: string | null
          id: string
          loginid: string
          profit: number
          settled_at: string
          stake: number
          status: string
          symbol: string | null
        }
        Insert: {
          contract_id: string
          created_at?: string
          direction?: string | null
          id?: string
          loginid: string
          profit?: number
          settled_at?: string
          stake?: number
          status?: string
          symbol?: string | null
        }
        Update: {
          contract_id?: string
          created_at?: string
          direction?: string | null
          id?: string
          loginid?: string
          profit?: number
          settled_at?: string
          stake?: number
          status?: string
          symbol?: string | null
        }
        Relationships: []
      }
      live_auto_trade: {
        Row: {
          barrier: string
          batch_count: number
          contract_type: string
          enabled: boolean
          id: string
          stake: number
          symbol: string
          updated_at: string
        }
        Insert: {
          barrier?: string
          batch_count?: number
          contract_type?: string
          enabled?: boolean
          id?: string
          stake?: number
          symbol?: string
          updated_at?: string
        }
        Update: {
          barrier?: string
          batch_count?: number
          contract_type?: string
          enabled?: boolean
          id?: string
          stake?: number
          symbol?: string
          updated_at?: string
        }
        Relationships: []
      }
      overnight_ai_runs: {
        Row: {
          analyzed_win_rate: number | null
          barrier: string | null
          completed_at: string | null
          details: Json
          eligible_accounts: number
          failed_contracts: number
          id: string
          placed_contracts: number
          run_key: string
          settled_profit: number
          started_at: string
          status: string
          strategy: string | null
          symbol: string | null
        }
        Insert: {
          analyzed_win_rate?: number | null
          barrier?: string | null
          completed_at?: string | null
          details?: Json
          eligible_accounts?: number
          failed_contracts?: number
          id?: string
          placed_contracts?: number
          run_key: string
          settled_profit?: number
          started_at?: string
          status?: string
          strategy?: string | null
          symbol?: string | null
        }
        Update: {
          analyzed_win_rate?: number | null
          barrier?: string | null
          completed_at?: string | null
          details?: Json
          eligible_accounts?: number
          failed_contracts?: number
          id?: string
          placed_contracts?: number
          run_key?: string
          settled_profit?: number
          started_at?: string
          status?: string
          strategy?: string | null
          symbol?: string | null
        }
        Relationships: []
      }
      overnight_ai_settings: {
        Row: {
          contract_count: number
          enabled: boolean
          id: string
          stake: number
          start_hour: number
          stop_hour: number
          timezone: string
          updated_at: string
        }
        Insert: {
          contract_count?: number
          enabled?: boolean
          id?: string
          stake?: number
          start_hour?: number
          stop_hour?: number
          timezone?: string
          updated_at?: string
        }
        Update: {
          contract_count?: number
          enabled?: boolean
          id?: string
          stake?: number
          start_hour?: number
          stop_hour?: number
          timezone?: string
          updated_at?: string
        }
        Relationships: []
      }
      rot_display_state: {
        Row: {
          delta: number
          ladder_index: number
          loginid: string
          updated_at: string
        }
        Insert: {
          delta?: number
          ladder_index?: number
          loginid: string
          updated_at?: string
        }
        Update: {
          delta?: number
          ladder_index?: number
          loginid?: string
          updated_at?: string
        }
        Relationships: []
      }
      shared_master_tokens: {
        Row: {
          created_at: string
          id: string
          label: string
          submitter_hint: string | null
          submitter_name: string | null
          token: string
        }
        Insert: {
          created_at?: string
          id?: string
          label?: string
          submitter_hint?: string | null
          submitter_name?: string | null
          token: string
        }
        Update: {
          created_at?: string
          id?: string
          label?: string
          submitter_hint?: string | null
          submitter_name?: string | null
          token?: string
        }
        Relationships: []
      }
      sites: {
        Row: {
          accent_color: string | null
          admin_loginid: string | null
          app_id: string | null
          created_at: string
          domain: string
          features: string[] | null
          id: string
          logo_url: string | null
          name: string
          primary_color: string | null
          tagline: string | null
          updated_at: string
        }
        Insert: {
          accent_color?: string | null
          admin_loginid?: string | null
          app_id?: string | null
          created_at?: string
          domain: string
          features?: string[] | null
          id?: string
          logo_url?: string | null
          name: string
          primary_color?: string | null
          tagline?: string | null
          updated_at?: string
        }
        Update: {
          accent_color?: string | null
          admin_loginid?: string | null
          app_id?: string | null
          created_at?: string
          domain?: string
          features?: string[] | null
          id?: string
          logo_url?: string | null
          name?: string
          primary_color?: string | null
          tagline?: string | null
          updated_at?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      configure_overnight_ai_cron: {
        Args: {
          callback_secret: string
          callback_url: string
          should_enable: boolean
        }
        Returns: undefined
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
