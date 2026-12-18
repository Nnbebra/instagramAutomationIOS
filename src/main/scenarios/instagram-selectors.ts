export const instagramSelectors = {
  tabs: {
    home: '~mainfeed-tab',
    search: '~explore-tab',
    reels: '~reels-tab',
    profile: '~profile-tab',
    notifications: '~activity-feed-tab',
  },
  home: {
    feedCell: '-ios class chain:**/XCUIElementTypeCell[`visible == 1`]',
    storiesTray: '-ios predicate string:(type == "XCUIElementTypeCell" OR type == "XCUIElementTypeCollectionView") AND (name CONTAINS[c] "story" OR label CONTAINS[c] "истори" OR label CONTAINS[c] "Story" OR name CONTAINS[c] "tray") AND visible == 1',
    storyAvatarSlot2: '-ios class chain:**/XCUIElementTypeCollectionView/**/XCUIElementTypeCell[`visible == 1`][2]',
    likeButton: '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "like-button" OR label CONTAINS[c] "Нравится" OR label CONTAINS[c] "Like") AND visible == 1',
    commentButton: '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "comment-button" OR label CONTAINS[c] "Комментир" OR label CONTAINS[c] "Comment") AND visible == 1',
    shareButton: '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "share-button" OR label CONTAINS[c] "Поделиться" OR label CONTAINS[c] "Share") AND visible == 1',
    saveButton: '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "save-button" OR label CONTAINS[c] "Сохранить" OR label CONTAINS[c] "Save") AND visible == 1',
    authorButton: '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "feed-item-header-user-button" OR name CONTAINS[c] "author" OR label CONTAINS[c] "Профиль") AND visible == 1',
  },
  stories: {
    viewer: '-ios predicate string:(type == "XCUIElementTypeCell" OR type == "XCUIElementTypeOther") AND (name CONTAINS[c] "story" OR name CONTAINS[c] "reel_viewer") AND visible == 1',
    closeButton: [
      '~story-close-button',
      '~close-button',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "close" OR label == "Закрыть" OR label == "Close" OR name == "story-close-button") AND visible == 1',
    ],
  },
  explore: {
    gridCell: '-ios class chain:**/XCUIElementTypeCollectionView/**/XCUIElementTypeCell[`visible == 1`]',
    firstTile: '-ios class chain:**/XCUIElementTypeCollectionView/**/XCUIElementTypeCell[`visible == 1`][1]',
  },
  notifications: {
    backButton: [
      '~back-button',
      '~Back',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Back" OR label == "Back" OR name == "Назад" OR label == "Назад") AND visible == 1',
    ],
    itemCell: '-ios class chain:**/XCUIElementTypeTable/**/XCUIElementTypeCell[`visible == 1`][1]',
  },
  reels: {
    player: '-ios predicate string:type == "XCUIElementTypeCell" AND name == "sundial-viewer-video-cell" AND visible == 1',
    playerFallback: '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "like-button" OR name == "comment-button") AND visible == 1',
    like: '~like-button',
    likeScoped: '-ios class chain:**/XCUIElementTypeCell[`name == "sundial-viewer-video-cell"`]/**/XCUIElementTypeButton[`name == "like-button" AND visible == 1`]',
    likeActive: '-ios class chain:**/XCUIElementTypeCell[`name == "sundial-viewer-video-cell"`]/**/XCUIElementTypeButton[`((name == "like-button" AND value == "1") OR name == "unlike-button" OR label CONTAINS[c] "Не нравится") AND visible == 1`]',
    repost: '~repost-button',
    repostScoped: '-ios class chain:**/XCUIElementTypeCell[`name == "sundial-viewer-video-cell"`]/**/XCUIElementTypeButton[`name == "repost-button" AND visible == 1`]',
    repostActive: '-ios class chain:**/XCUIElementTypeCell[`name == "sundial-viewer-video-cell"`]/**/XCUIElementTypeButton[`name == "repost-button" AND (value == "1" OR label CONTAINS[c] "Удалить репост") AND visible == 1`]',
    send: '~send-button',
    sendScoped: '-ios class chain:**/XCUIElementTypeCell[`name == "sundial-viewer-video-cell"`]/**/XCUIElementTypeButton[`name == "send-button" AND visible == 1`]',
    comments: '~comment-button',
    commentsScoped: '-ios class chain:**/XCUIElementTypeCell[`name == "sundial-viewer-video-cell"`]/**/XCUIElementTypeButton[`(name == "comment-button" OR name == "ufi-comment-button") AND visible == 1`]',
    follow: '~follow-button',
    followScoped: '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "follow-button" OR label CONTAINS[c] "Подписаться" OR label CONTAINS[c] "Follow") AND visible == 1',
    save: '~save-button',
    saveScoped: '-ios class chain:**/XCUIElementTypeCell[`name == "sundial-viewer-video-cell"`]/**/XCUIElementTypeButton[`name == "save-button" AND visible == 1`]',
    authorName: '-ios predicate string:type == "XCUIElementTypeButton" AND (name BEGINSWITH "Post by " OR label BEGINSWITH "Post by " OR name BEGINSWITH "Reel by " OR label BEGINSWITH "Публикация от " OR name == "reel-author-name" OR name == "reels_author_name" OR label CONTAINS[c] "Профиль") AND visible == 1',
    overlay: {
      shareCell: '-ios predicate string:type == "XCUIElementTypeCell" AND name == "supershare-v3-cell" AND visible == 1',
      close: '-ios predicate string:type == "XCUIElementTypeButton" AND label == "Закрыть" AND visible == 1',
      back: '-ios predicate string:type == "XCUIElementTypeButton" AND label == "Назад" AND visible == 1',
      backdrop: '~bottom_sheet_background',
      commentSheet: '-ios predicate string:type == "XCUIElementTypeOther" AND name CONTAINS[c] "comment" AND name CONTAINS[c] "sheet" AND visible == 1',
      partialModal: '-ios predicate string:type == "XCUIElementTypeOther" AND name == "ig-partial-modal-sheet-view-controller-content" AND visible == 1',
    },
  },
  search: {
    // CAUTION: entry must match ONLY the actual search text field on the
    // Explore screen. The previous broad predicate (Button OR Other +
    // CONTAINS[c] "search") matched invisible accessibility nodes via the
    // lenient firstDisplayedSelector pass -> taps landed nowhere and the
    // probe silently skipped typing. Verified on-device via wda-actions.log.
    entry: [
      '-ios predicate string:type == "XCUIElementTypeSearchField" AND visible == 1',
      '-ios predicate string:type == "XCUIElementTypeTextField" AND (name CONTAINS[c] "search" OR label CONTAINS[c] "поиск" OR label CONTAINS[c] "Search" OR value CONTAINS[c] "Поиск") AND visible == 1',
      '~search-entry',
    ],
    field: [
      '-ios predicate string:(type == "XCUIElementTypeSearchField" OR type == "XCUIElementTypeTextField") AND visible == 1',
      '-ios predicate string:(type == "XCUIElementTypeSearchField" OR type == "XCUIElementTypeTextField") AND (name CONTAINS[c] "search" OR label CONTAINS[c] "поиск" OR label CONTAINS[c] "Search" OR value CONTAINS[c] "Search") AND visible == 1',
      '~search_input',
    ],
    keyboardSearchKey: '-ios predicate string:(type == "XCUIElementTypeKey" OR type == "XCUIElementTypeButton") AND (name == "Search" OR label == "Search" OR name == "search" OR label == "search" OR name == "Поиск" OR label == "Поиск" OR name == "Найти" OR label == "Найти" OR name == "Return" OR label == "Return" OR name == "return" OR label == "return" OR name == "Ввод" OR label == "Ввод" OR name == "ввод" OR label == "ввод" OR name == "Go" OR label == "Go") AND visible == 1',
    firstSuggestion: '-ios class chain:**/XCUIElementTypeTable/**/XCUIElementTypeCell[`visible == 1`][1]',
    reelsResultTab: '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "reels" OR label CONTAINS[c] "Reels" OR name == "Reels" OR label == "Reels") AND visible == 1',
    videoCell: '-ios class chain:**/XCUIElementTypeCell[`(name CONTAINS[c] "video" OR name CONTAINS[c] "sundial" OR name CONTAINS[c] "reel" OR label CONTAINS[c] "видео" OR label CONTAINS[c] "reel") AND visible == 1`][1]',
    backButton: [
      '~back-button',
      '~Back',
      '~Назад',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Back" OR label == "Back" OR name == "Назад" OR label == "Назад" OR label CONTAINS[c] "назад" OR label CONTAINS[c] "back") AND visible == 1',
      '-ios class chain:**/XCUIElementTypeNavigationBar/**/XCUIElementTypeButton[`visible == 1`][1]',
    ],
    profileIndicator: '-ios predicate string:(label == "Подписаться" OR label == "Follow" OR label == "Сообщение" OR label == "Message" OR label CONTAINS[c] "публикац" OR label CONTAINS[c] "posts") AND visible == 1',
  },
  account: {
    switcher: '~user-switch-title-button',
    accountByUsername: (username: string): string =>
      `-ios predicate string:type == "XCUIElementTypeButton" AND name BEGINSWITH "Профиль (INSTAGRAM), ${username}"`,
  },
  profile: {
    reelsTab: '-ios predicate string:type == "XCUIElementTypeCell" AND name == "Reels" AND visible == 1',
    firstReel: '-ios class chain:**/XCUIElementTypeCell[`name == "reels-video-thumbnail" AND visible == 1`][1]',
  },
  publish: {
    create: [
      '~create',
      '~profile-add-button',
      '~new-post-button',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "profile-add-button" OR label CONTAINS[c] "меню создания" OR name == "create" OR name == "create-button" OR label CONTAINS[c] "Создать" OR label CONTAINS[c] "Create" OR label == "Создать") AND visible == 1',
      '-ios class chain:**/XCUIElementTypeTabBar/**/XCUIElementTypeButton[`label CONTAINS[c] "Создать" OR label CONTAINS[c] "Create"`]',
    ],
    latestVideo: '-ios class chain:**/XCUIElementTypeCell[`name BEGINSWITH "gallery-video-cell-" AND visible == 1`][1]',
    videoByAccessibleName: (fileName: string): string => {
      const escaped = fileName.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
      return `-ios predicate string:type == "XCUIElementTypeCell" AND visible == 1 AND (name CONTAINS[c] "${escaped}" OR label CONTAINS[c] "${escaped}")`;
    },
    next: [
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "Далее" OR label CONTAINS[c] "Далее" OR name CONTAINS[c] "Next" OR label CONTAINS[c] "Next" OR name CONTAINS[c] "chevron" OR label CONTAINS[c] "Поделиться" OR name == "share-button" OR name == "send-to-button" OR name == "reels-gallery-selection-next") AND visible == 1',
      '-ios class chain:**/XCUIElementTypeButton[`label CONTAINS[c] "Далее" OR label CONTAINS[c] "Next" OR name CONTAINS[c] "Next" OR name CONTAINS[c] "Далее"`]',
      '~sundial-right-chevron-далее-button',
      '~send-to-button',
      '~reels-gallery-selection-next',
      '~gallery-selection-next',
      '~next-button',
      '-ios class chain:**/XCUIElementTypeNavigationBar/**/XCUIElementTypeButton[`label == "Далее" OR label == "Next" OR name == "Next" OR name == "Далее"`]',
    ],
    mediaSeederImport: '~import.requested',
    mediaSeederSuccess: '~import.status',
    allowPhotoAccess: '-ios predicate string:type == "XCUIElementTypeButton" AND (label == "Allow" OR label == "Разрешить" OR label CONTAINS[c] "Разрешить доступ") AND visible == 1',
    caption: [
      '-ios predicate string:type == "XCUIElementTypeTextView" AND name == "caption-cell-text-view" AND visible == 1',
      '~caption-cell-text-view',
      '~caption-input',
      '-ios predicate string:(type == "XCUIElementTypeTextView" OR type == "XCUIElementTypeTextField") AND (name CONTAINS[c] "caption" OR label CONTAINS[c] "подпись" OR value CONTAINS[c] "подпись" OR value CONTAINS[c] "caption" OR label CONTAINS[c] "Write a caption") AND visible == 1',
    ],
    share: [
      '~share-sheet-share-button',
      '~share-button',
      '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "share-sheet-share-button" OR name == "Share" OR label == "Share" OR name == "Поделиться" OR label == "Поделиться") AND label != "Поделиться профилем" AND label != "Share profile" AND visible == 1',
      '-ios class chain:**/XCUIElementTypeButton[`name == "share-sheet-share-button" OR (label == "Поделиться" AND name != "Поделиться профилем") OR (label == "Share" AND name != "Share profile")`]',
    ],
    audioRecommendation: '-ios predicate string:(type == "XCUIElementTypeStaticText" OR type == "XCUIElementTypeOther") AND (label CONTAINS[c] "Рекомендуемая аудиодорожка" OR name CONTAINS[c] "Рекомендуемая аудиодорожка" OR label CONTAINS[c] "Recommended audio" OR name CONTAINS[c] "Recommended audio" OR label CONTAINS[c] "Suggested audio" OR name CONTAINS[c] "Suggested audio") AND visible == 1',
    audioSkip: '-ios predicate string:type == "XCUIElementTypeButton" AND (name CONTAINS[c] "Пропустить" OR label CONTAINS[c] "Пропустить" OR name CONTAINS[c] "Skip" OR label CONTAINS[c] "Skip") AND visible == 1',
    originalAudioConsent: '-ios predicate string:type == "XCUIElementTypeStaticText" AND (label CONTAINS[c] "оригинального аудио" OR label CONTAINS[c] "Original audio" OR label CONTAINS[c] "Информация о Reels" OR label CONTAINS[c] "Где ещё поделиться" OR label CONTAINS[c] "Where else to share") AND visible == 1',
    originalAudioConsentShare: '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Готово" OR label == "Готово" OR name == "Done" OR label == "Done" OR name == "Поделиться" OR label == "Поделиться" OR name == "Share" OR label == "Share" OR name == "OK" OR label == "OK" OR name == "direct_recipient_bottom_button") AND label != "Поделиться профилем" AND visible == 1',
    reelsInfoConsent: '-ios predicate string:(type == "XCUIElementTypeStaticText" OR type == "XCUIElementTypeOther") AND (name == "direct_recipient_bottom_button" OR label CONTAINS[c] "Информация о Reels" OR label CONTAINS[c] "Информация о видео" OR label CONTAINS[c] "Обновление оригинального аудио" OR label CONTAINS[c] "оригинального аудио" OR label CONTAINS[c] "Original audio" OR label CONTAINS[c] "общедоступным" OR label CONTAINS[c] "Где ещё поделиться" OR label CONTAINS[c] "Where else to share") AND visible == 1',
    reelsInfoConsentShare: '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Готово" OR label == "Готово" OR name == "Done" OR label == "Done" OR name == "Поделиться" OR label == "Поделиться" OR name == "Share" OR label == "Share" OR name == "Далее" OR label == "Далее" OR name == "OK" OR label == "OK" OR name == "direct_recipient_bottom_button") AND label != "Поделиться профилем" AND visible == 1',
  },
  overlays: {
    startOver: '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Начать сначала" OR label == "Начать сначала" OR name CONTAINS[c] "Start over" OR label CONTAINS[c] "Start over") AND visible == 1',
    saveDraft: '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Сохранить черновик" OR label == "Сохранить черновик" OR name CONTAINS[c] "Save draft" OR label CONTAINS[c] "Save draft") AND visible == 1',
    continueEditing: '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Продолжить редактирование" OR label == "Продолжить редактирование" OR name CONTAINS[c] "Continue editing" OR label CONTAINS[c] "Continue editing" OR name == "Остаться" OR label == "Остаться") AND visible == 1',
    discardDraft: '-ios predicate string:type == "XCUIElementTypeButton" AND (name == "Сбросить" OR label == "Сбросить" OR name == "Сбросить изменения" OR label == "Сбросить изменения" OR name == "Сбросить черновик" OR label == "Сбросить черновик" OR name == "Сбросить видео" OR label == "Сбросить видео" OR name == "Сбросить публикацию" OR label == "Сбросить публикацию" OR name == "Удалить" OR label == "Удалить" OR name == "Discard" OR label == "Discard" OR name == "Discard draft" OR label == "Discard draft" OR name == "Discard video" OR label == "Discard video" OR name == "Опубликовать черновик" OR label == "Опубликовать черновик") AND visible == 1',
    editsPromoSheet: '-ios predicate string:(type == "XCUIElementTypeStaticText" OR type == "XCUIElementTypeOther") AND (label CONTAINS[c] "Edits" OR name CONTAINS[c] "Edits" OR label CONTAINS[c] "Усовершенствуйте" OR name CONTAINS[c] "Усовершенствуйте") AND visible == 1',
  },
} as const;

export const instagramPresetSelectors = {
  allowedClickSelectors: [
    instagramSelectors.reels.like,
    instagramSelectors.reels.repost,
    instagramSelectors.reels.send,
  ],
  profileSwitcherSelector: instagramSelectors.account.switcher,
  profileSelectors: [
    instagramSelectors.account.accountByUsername('wexblood007'),
    instagramSelectors.account.accountByUsername('wexblood676767'),
  ],
};
