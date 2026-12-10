from mermia_contracts.tools.gen_db_models import DEFAULT_MIGRATIONS_DIR


def test_uuid_v7_license_notice_is_kept_in_the_foundations_migration() -> None:
    (path,) = DEFAULT_MIGRATIONS_DIR.glob("*_foundations.sql")
    text = path.read_text()
    assert "Copyright (c) 2024-2025, Daniel Vérité" in text
    assert "Permission to use, copy, modify, and distribute this software" in text
    assert "In no event shall Daniel Vérité be liable" in text
    assert "Daniel Vérité specifically disclaims any warranties" in text
    assert "https://github.com/dverite/postgres-uuidv7-sql" in text


def test_migrations_are_timestamped_and_ordered() -> None:
    names = sorted(p.name for p in DEFAULT_MIGRATIONS_DIR.glob("*.sql"))
    assert [n.split("_", 1)[1] for n in names] == [
        "foundations.sql",
        "enums.sql",
        "identity_and_sources.sql",
        "ingestion.sql",
        "catalog_and_sales.sql",
        "control.sql",
        "costing.sql",
        "metrics.sql",
        "rls_location_scope.sql",
        "read_rpcs_first4.sql",
        "apply_rollback_batch.sql",
        "costing_engine.sql",
        "apply_pending_change.sql",
        "apply_recipe_upsert.sql",
        "backfill_attempts.sql",
        "costing_change_days.sql",
        "nightly_dish_costs.sql",
        "location_timezone_check.sql",
        "rpc_arg_errors.sql",
        "closed_weekdays.sql",
        "read_rpcs_cost.sql",
        "read_rpcs_sales.sql",
        "iva_by_tax_rate.sql",
        "cost_alerts.sql",
        "audit_fixes.sql",
        "pos_tables.sql",
        "pos_roles_cannot_approve.sql",
        "main_tables_by_role.sql",
        "erp_tables.sql",
        "read_rpcs_require_role.sql",
        "pos_sync_read.sql",
        "pos_sync_converge.sql",
        "pos_push_apply.sql",
        "api_platform.sql",
        "pos_name_limits.sql",
        "pairing_pin_hardening.sql",
        "qr_pairing.sql",
        "device_admin.sql",
        "pos_revoke_truncate_trigger_rest.sql",
        "pos_sales_facts.sql",
        "pos_merged_away_voids.sql",
        "pos_merge_order.sql",
        "pos_voids_only_ticket.sql",
        "pos_gap_acknowledge.sql",
        "pos_merge_duplicate_end.sql",
        "pairing_retry_proof.sql",
        "pos_sales_cutover_lock.sql",
        "pos_shift_conflict.sql",
        "pos_shift_recount.sql",
        "pos_reproject_chunk.sql",
        "pos_cutover_batches.sql",
        "pos_autostart_cutover_lock.sql",
        "pos_shift_took_part.sql",
        "pos_sales_fact_id_grant.sql",
        "sales_recounting_flag.sql",
        "pos_shift_clear_repick.sql",
        "sales_recounting_previous.sql",
        "sales_held_meta.sql",
        "sales_held_no_data.sql",
        "pos_shift_reason_by.sql",
        "sales_recounting_pos_days.sql",
        "sales_review_permission.sql",
        "sales_recounting_live_days.sql",
        "pos_merge_clear_counts_once.sql",
        "pos_price_changed_hold.sql",
        "pos_merge_clear_carries.sql",
        "pos_shift_close_received.sql",
        "pos_clear_followups.sql",
        "menu_item_marks.sql",
        "pos_merge_chain_tickets.sql",
        "menu_marks_followups.sql",
        "pos_clear_chain_update_app.sql",
        "menu_item_writes.sql",
        "pos_order_end_received.sql",
        "tax_default_history.sql",
        "pos_order_end_history.sql",
    ]
    assert all(n.split("_", 1)[0].isdigit() and len(n.split("_", 1)[0]) == 14 for n in names)
