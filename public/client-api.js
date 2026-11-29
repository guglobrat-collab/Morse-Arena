(function initMorseBackendClient() {
  let serverUserId = null;
  let serverConfig = { botUsername: '', channelUsername: '', vipStarsPrice: 150 };
  let syncTimer = null;

  async function authWithServer() {
    try {
      const initData = (window.Telegram && Telegram.WebApp && Telegram.WebApp.initData) || '';
      let devUserId = localStorage.getItem('morse_dev_uid');
      if (!devUserId) {
        devUserId = 'pc_' + Math.floor(100000 + Math.random() * 900000);
        localStorage.setItem('morse_dev_uid', devUserId);
      }

      const res = await fetch('/api/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ initData, devUserId })
      });
      if (!res.ok) return;
      const data = await res.json();
      if (!data.user) return;

      serverUserId = data.user.id;
      serverConfig = data.config || serverConfig;

      // Синхронизируем данные с сервера в локальный state
      Object.assign(state, {
        coins: data.user.coins,
        mmr: data.user.mmr,
        wins: data.user.wins,
        wordsCompleted: data.user.wordsCompleted,
        isVip: data.user.isVip,
        vipExpiresAt: data.user.vipExpiresAt,
        theme: data.user.theme || state.theme,
        unlockedThemes: data.user.unlockedThemes || state.unlockedThemes,
        sponsorClaimed: data.user.sponsorClaimed,
        referrals: data.user.referrals || [],
        achievements: Object.assign({}, state.achievements, data.user.achievements || {}),
        achProgress: Object.assign({}, state.achProgress, data.user.achProgress || {})
      });

      const vipBtn = document.getElementById('buyVipBtn');
      if (vipBtn && serverConfig.vipStarsPrice) {
        vipBtn.innerText = state.isVip
          ? `⭐ Продлить VIP на 3 мес. (${serverConfig.vipStarsPrice} Stars)`
          : `⭐ Купить VIP на 3 мес. (${serverConfig.vipStarsPrice} Stars)`;
      }

      updateHeaderUI();
      renderReferrals();
      loadServerTop100();
    } catch (e) {
      console.warn('Оффлайн-режим (сервер недоступен):', e.message);
    }
  }

  // Перехватываем saveState() для автоматической отправки на сервер
  const origSaveState = window.saveState;
  window.saveState = function () {
    if (typeof origSaveState === 'function') origSaveState();
    if (!serverUserId) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      fetch('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: serverUserId,
          patch: {
            coins: state.coins,
            mmr: state.mmr,
            wins: state.wins,
            wordsCompleted: state.wordsCompleted,
            theme: state.theme,
            unlockedThemes: state.unlockedThemes,
            achievements: state.achievements,
            achProgress: state.achProgress,
            lastDailyClaimDay: state.lastDailyClaimDay,
            practiceCompletedCount: state.practiceCompletedCount,
            practiceBonusClaimed: state.practiceBonusClaimed,
            practiceStartTime: state.practiceStartTime,
            interceptsSolved: state.interceptsSolved,
            blindWordsSolved: state.blindWordsSolved
          }
        })
      }).catch(() => {});
    }, 600);
  };

  // Реальный Топ-100 с сервера (подмешиваем реальных игроков в таблицу)
  async function loadServerTop100() {
    try {
      const res = await fetch('/api/top');
      if (!res.ok) return;
      const data = await res.json();
      if (!Array.isArray(data.top)) return;

      data.top.forEach(realUser => {
        if (String(realUser.id) === String(serverUserId)) return;
        const idx = GLOBAL_LADDER_BASE.findIndex(x => x.realId === realUser.id);
        const entry = {
          realId: realUser.id,
          name: realUser.name,
          avatar: realUser.avatar || realUser.name[0].toUpperCase(),
          mmr: realUser.mmr,
          vip: !!realUser.vip,
          isMe: false
        };
        if (idx >= 0) GLOBAL_LADDER_BASE[idx] = entry;
        else GLOBAL_LADDER_BASE.push(entry);
      });
      renderTop100();
    } catch (e) {}
  }

  // Реальные реферальные ссылки
 // Реальные реферальные ссылки
  function getRealRefUrl() {
    const botUser = (serverConfig.botUsername || '').replace(/^@/, '').trim();
    const tgId = window.Telegram?.WebApp?.initDataUnsafe?.user?.id;
    const uid = serverUserId || tgId;

    if (botUser && uid) {
      return `https://t.me/${botUser}?start=ref_${uid}`;
    }
    if (botUser) {
      return `https://t.me/${botUser}`;
    }
    return window.location.href.split('#')[0].split('?')[0];
  }

  function getInviteText() {
    return (
      '📡 Морзе Арена — игра с азбукой Морзе прямо в Telegram!\n' +
      'Расшифровывай сигналы на скорость, прокачивай реакцию и поднимайся в Топ-100 игроков. Залетай по моей ссылке и забирай бонус 👇'
    );
  }

  window.copyRefLink = function () {
    const link = getRealRefUrl();
    const fullMessage = `${getInviteText()}\n${link}`;
    try { navigator.clipboard?.writeText(fullMessage); } catch (e) {}
    showCustomAlert(
      `✅ Приглашение скопировано!\n\n${getInviteText()}\n\n🔗 ${link}`,
      '👥 РЕФЕРАЛЫ'
    );
  };

  window.inviteFriendRef = function () {
    const link = getRealRefUrl();
    const text = getInviteText();
    const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`;
    if (window.Telegram && Telegram.WebApp && Telegram.WebApp.openTelegramLink) {
      Telegram.WebApp.openTelegramLink(shareUrl);
    } else {
      window.open(shareUrl, '_blank');
    }
  };

  // Реальная проверка подписки на канал
  window.subscribeSponsorChannel = function () {
    if (state.sponsorClaimed) { showCustomAlert('Уже получено!'); return; }
    const ch = (serverConfig.channelUsername || '').replace(/^@/, '');
    if (!ch) {
      showCustomAlert('Канал ещё не указан в файле .env на сервере!', '📢 КАНАЛ');
      return;
    }
    const url = `https://t.me/${ch}`;
    if (window.Telegram && Telegram.WebApp && Telegram.WebApp.openTelegramLink) {
      Telegram.WebApp.openTelegramLink(url);
    } else {
      window.open(url, '_blank');
    }

    showCustomConfirm(
      `Подпишитесь на канал @${ch} и нажмите «Проверить», чтобы получить +100 🪙 и медаль (+45 🪙)!`,
      async () => {
        try {
          const res = await fetch('/api/check-channel', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userId: serverUserId })
          });
          const data = await res.json();
          if (data.ok && data.user) {
            state.sponsorClaimed = true;
            state.coins = data.user.coins;
            state.achievements.channel = true;
            updateHeaderUI();
            spawnFloatingGain('+145 🪙');
            showCustomAlert('🎉 Подписка подтверждена! Начислено +145 🪙.', '📢 КАНАЛ');
          } else {
            showCustomAlert(data.message || 'Подписка не найдена.', '📢 ПРОВЕРКА');
          }
        } catch (e) {
          showCustomAlert('Нет связи с сервером.', '⚠️ ОШИБКА');
        }
      },
      '📢 ПРОВЕРКА ПОДПИСКИ',
      'Проверить',
      'Позже',
      null,
      true
    );
  };

  // Реальная оплата VIP на 3 месяца через Telegram Stars
  window.buyVipStatus = async function () {
    if (!serverUserId) {
      showCustomAlert('Сервер не подключён.', '👑 VIP');
      return;
    }
    try {
      const res = await fetch('/api/create-vip-invoice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: serverUserId })
      });
      const data = await res.json();
      if (!data.invoiceLink) {
        showCustomAlert(data.error || 'Не удалось создать счёт Stars.', '👑 VIP');
        return;
      }
      if (window.Telegram && Telegram.WebApp && Telegram.WebApp.openInvoice) {
        Telegram.WebApp.openInvoice(data.invoiceLink, (status) => {
          if (status === 'paid') {
            setTimeout(authWithServer, 1200);
            showCustomAlert('👑 Оплата прошла! VIP на 3 месяца активирован.', '👑 VIP');
          }
        });
      } else {
        window.open(data.invoiceLink, '_blank');
      }
    } catch (e) {
      showCustomAlert('Ошибка связи с сервером оплаты.', '👑 VIP');
    }
  };

  authWithServer();
})();
