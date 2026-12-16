import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SETUP_FIELDS, type SetupFieldState, type SetupFieldsResponse } from '@cgel/shared';
import { ApiRequestError } from './api.js';
import { buildSetupCards, initialDrafts } from './logic.js';
import { SetupFieldCard, submitCardSave } from './SetupPage.js';

const cards = buildSetupCards(SETUP_FIELDS);
const getCard = (id: string) => cards.find((c) => c.id === id)!;

function makeStates(overrides: Partial<Record<string, Partial<SetupFieldState>>> = {}): SetupFieldState[] {
  return SETUP_FIELDS.map((f) => ({ key: f.key, isSet: false, value: null, ...overrides[f.key] }));
}

describe('SetupFieldCard 卡片儲存顯示', () => {
  it('未修改時不顯示儲存與還原按鈕，徽章顯示未設定', () => {
    const states = makeStates();
    const html = renderToStaticMarkup(
      <SetupFieldCard
        card={getCard('CESIUM_ION_TOKEN')}
        states={states}
        drafts={initialDrafts(SETUP_FIELDS, states)}
        errors={{}}
        passcodeConfirm=""
        onPasscodeConfirm={vi.fn()}
        onDraft={vi.fn()}
        onSave={vi.fn()}
        onReset={vi.fn()}
      />,
    );
    expect(html).toContain('data-dirty="false"');
    expect(html).toContain('未設定');
    expect(html).not.toContain('>儲存<');
    expect(html).not.toContain('>還原<');
  });

  it('有修改時卡片右下出現醒目的主要「儲存」按鈕與「還原」按鈕', () => {
    const states = makeStates();
    const drafts = initialDrafts(SETUP_FIELDS, states);
    drafts['CESIUM_ION_TOKEN'] = { input: 'new-token', clear: false };
    const html = renderToStaticMarkup(
      <SetupFieldCard
        card={getCard('CESIUM_ION_TOKEN')}
        states={states}
        drafts={drafts}
        errors={{}}
        passcodeConfirm=""
        onPasscodeConfirm={vi.fn()}
        onDraft={vi.fn()}
        onSave={vi.fn()}
        onReset={vi.fn()}
      />,
    );
    expect(html).toContain('data-dirty="true"');
    expect(html).toContain('>還原<');
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*class="[^"]*ui-btn-primary[^"]*"[^>]*>儲存<\/button>/);
  });

  it('存好後卡片內顯示「已儲存」且狀態徽章同步為「已設定」', () => {
    const states = makeStates({ CESIUM_ION_TOKEN: { isSet: true, value: null } });
    const html = renderToStaticMarkup(
      <SetupFieldCard
        card={getCard('CESIUM_ION_TOKEN')}
        states={states}
        drafts={initialDrafts(SETUP_FIELDS, states)}
        errors={{}}
        saved
        passcodeConfirm=""
        onPasscodeConfirm={vi.fn()}
        onDraft={vi.fn()}
        onSave={vi.fn()}
        onReset={vi.fn()}
      />,
    );
    expect(html).toContain('data-saved="true"');
    expect(html).toContain('已設定');
    expect(html).toContain('已儲存');
    expect(html).not.toContain('>儲存<');
  });

  it('失敗時錯誤顯示在卡片內（含欄位錯誤與卡片儲存失敗訊息）', () => {
    const states = makeStates();
    const drafts = initialDrafts(SETUP_FIELDS, states);
    drafts['PORT'] = { input: '99999', clear: false };
    const html = renderToStaticMarkup(
      <SetupFieldCard
        card={getCard('PORT')}
        states={states}
        drafts={drafts}
        errors={{ PORT: '埠號要在 1024 到 65535 之間。' }}
        cardError="無法寫入 .env"
        passcodeConfirm=""
        onPasscodeConfirm={vi.fn()}
        onDraft={vi.fn()}
        onSave={vi.fn()}
        onReset={vi.fn()}
      />,
    );
    expect(html).toContain('埠號要在 1024 到 65535 之間。');
    expect(html).toContain('沒有儲存');
    expect(html).toContain('無法寫入 .env');
  });
});

describe('submitCardSave 單卡儲存流程', () => {
  it('只送出該張卡片的欄位（TDX 成對兩格一起送），成功後保留其他卡片的未儲存草稿', async () => {
    const states = makeStates({ ADMIN_PASSCODE: { isSet: true } });
    const drafts = initialDrafts(SETUP_FIELDS, states);
    drafts['TDX_CLIENT_ID'] = { input: 'my-tdx-id', clear: false };
    drafts['TDX_CLIENT_SECRET'] = { input: 'my-tdx-secret', clear: false };
    drafts['CWA_API_KEY'] = { input: 'unsaved-cwa', clear: false };

    const updatedResp: SetupFieldsResponse = {
      firstRun: false,
      restartPending: true,
      supervised: true,
      fields: makeStates({
        ADMIN_PASSCODE: { isSet: true },
        TDX_CLIENT_ID: { isSet: true, value: 'my-tdx-id' },
        TDX_CLIENT_SECRET: { isSet: true, value: null },
      }),
    };
    const updateFields = vi.fn().mockResolvedValue(updatedResp);

    const res = await submitCardSave({
      card: getCard('TDX_CLIENT_ID'),
      states,
      drafts,
      passcodeConfirm: '',
      updateFields,
    });

    expect(updateFields).toHaveBeenCalledTimes(1);
    expect(updateFields).toHaveBeenCalledWith({
      values: { TDX_CLIENT_ID: 'my-tdx-id', TDX_CLIENT_SECRET: 'my-tdx-secret' },
    });
    expect(res.kind).toBe('saved');
    if (res.kind === 'saved') {
      expect(res.nextDrafts['TDX_CLIENT_ID']).toEqual({ input: 'my-tdx-id', clear: false });
      expect(res.nextDrafts['TDX_CLIENT_SECRET']).toEqual({ input: '', clear: false });
      expect(res.nextDrafts['CWA_API_KEY']).toEqual({ input: 'unsaved-cwa', clear: false });
    }
  });

  it('主辦人密碼卡檢查兩次輸入一致，不一致時不呼叫 API', async () => {
    const states = makeStates({ ADMIN_PASSCODE: { isSet: true } });
    const drafts = initialDrafts(SETUP_FIELDS, states);
    drafts['ADMIN_PASSCODE'] = { input: 'newpass123', clear: false };
    const updateFields = vi.fn();

    const mismatch = await submitCardSave({
      card: getCard('ADMIN_PASSCODE'),
      states,
      drafts,
      passcodeConfirm: 'different123',
      updateFields,
    });
    expect(mismatch).toEqual({
      kind: 'validation-error',
      fieldErrors: { ADMIN_PASSCODE: '兩次輸入的密碼不一樣。' },
    });
    expect(updateFields).not.toHaveBeenCalled();
  });

  it('伺服器回傳 400 或網路錯誤時回傳卡片內錯誤結果', async () => {
    const states = makeStates();
    const drafts = initialDrafts(SETUP_FIELDS, states);
    drafts['CWA_API_KEY'] = { input: 'bad-key', clear: false };

    const invalidRes = await submitCardSave({
      card: getCard('CWA_API_KEY'),
      states,
      drafts,
      passcodeConfirm: '',
      updateFields: vi.fn().mockRejectedValue(new ApiRequestError(400, 'setup_invalid_value', '中央氣象署金鑰格式不正確')),
    });
    expect(invalidRes).toEqual({
      kind: 'field-error',
      key: 'CWA_API_KEY',
      message: '中央氣象署金鑰格式不正確',
    });

    const netRes = await submitCardSave({
      card: getCard('CWA_API_KEY'),
      states,
      drafts,
      passcodeConfirm: '',
      updateFields: vi.fn().mockRejectedValue(new ApiRequestError(0, 'network', '連不上伺服器')),
    });
    expect(netRes).toEqual({
      kind: 'card-error',
      message: '連不上伺服器',
    });
  });
});
