CREATE OR REPLACE FUNCTION delete_transfer_by_id(
  p_transfer_id uuid
) RETURNS jsonb AS $$
DECLARE
  v_deleted_transactions_count integer;
  v_reversal_success boolean := true;
BEGIN
  -- 1. BẮT ĐẦU GIAO DỊCH (TRANSACTION BLOCK) để đảm bảo tính nguyên tử
  PERFORM pg_advisory_lock(p_transfer_id::int); -- Khóa tài nguyên tạm thời

  RAISE NOTICE 'Bắt đầu hoàn tác các chuyển động tài khoản cho Transfer ID: %', p_transfer_id;

  -- ==============================================================
  -- PHẦN A: HOÀN TÁC VÀ XÓA TRÊN ACCOUNT_MOVEMENTS (Sổ Cái)
  -- ==============================================================
  WITH movements_to_delete AS (
    SELECT 
      * FROM public.account_movements 
    WHERE transfer_id = p_transfer_id AND source_transaction_id IS NOT NULL -- Đảm bảo chỉ lấy các movement liên quan đến giao dịch đã bị xóa/hoàn tác
  )
  -- Vòng lặp để hoàn tác từng movement và cập nhật balance log
  FOR record IN SELECT * FROM movements_to_delete LOOP
    -- BƯỚC QUAN TRỌNG: HOÀN TÁC bằng cách gọi hàm update_account_balance đã sửa.
    -- Ta truyền giá trị âm (-record.amount) để đảo ngược tác động tài chính.
    PERFORM public.update_account_balance(
      record.space_id, 
      current_user(), -- Giả sử ta có thể lấy user ID hiện tại qua hàm current_user() hoặc biến session.
      record.account_kind, 
      -record.amount, -- HOÀN TÁC: Đảo ngược dấu của amount
      'Xóa giao dịch chuyển khoản liên quan.'
    );

    -- XÓA RECORD MOVEMENTS sau khi hoàn tác thành công log số dư
    DELETE FROM public.account_movements WHERE id = record.id;
  END LOOP;


  -- ==============================================================
  -- PHẦN B: HOÀN TÁC VÀ XÓA TRÊN TRANSACTIONS (Giao dịch gốc)
  -- ==============================================================

  DELETE FROM public.transactions WHERE transfer_id = p_transfer_id;
  GET DIAGNOSTICS v_deleted_transactions_count = ROW_COUNT;


  -- ==============================================================
  -- PHẦN C: BÁO CÁO VÀ HOÀN TẤT
  -- ==============================================================

  IF v_deleted_transactions_count > 0 THEN
    RETURN jsonb_build_object(
      'success', true,
      'message', 'Đã hoàn tác và xóa thành công giao dịch chuyển khoản cùng tất cả các movement liên quan.',
      'records_deleted', v_deleted_transactions_count
    );
  ELSE
    RETURN jsonb_build_object(
      'success', false,
      'message', 'Không tìm thấy giao dịch nào với Transfer ID này để xóa.'
    );
  END IF;

EXCEPTION
  WHEN others THEN
    -- Trong trường hợp lỗi xảy ra giữa chừng, hệ thống sẽ tự động rollback do transaction block
    RETURN jsonb_build_object(
      'success', false, 
      'message', 'LỖI NGHIỆP VỤ: Không thể hoàn tác giao dịch chuyển khoản. Lý do: ' || SQLERRM
    );
END;
$$ LANGUAGE plpgsql VOLATILE SECURITY INVOKER;