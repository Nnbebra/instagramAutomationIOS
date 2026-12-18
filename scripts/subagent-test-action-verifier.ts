import {
  verifyLikeAction,
  verifyCommentSheetAction,
  verifyRepostAction,
  verifyFollowAction,
} from '../src/main/action-verifier.js';

async function runActionVerifierSubagentTest() {
  console.log('=== [Subagent: Action Verifier Test] Starting strict accounting simulation ===');

  let verifiedLikes = 0;
  let verifiedComments = 0;
  let verifiedReposts = 0;
  let verifiedFollows = 0;
  let rejectedActions = 0;

  // 1. Test verified like (mock element returning value '1')
  const mockLikedElement = {
    isDisplayed: async () => true,
    getAttribute: async (attr: string) => (attr === 'value' ? '1' : null),
  };
  const mockDriverLiked = {
    getPageSource: async () => '<XCUIElementTypeButton name="like-button" value="1" label="Нравится" />',
    $: async () => mockLikedElement,
  } as any;
  const likeResult1 = await verifyLikeAction(mockDriverLiked, false, 500);
  if (likeResult1.verified) {
    verifiedLikes += 1;
  } else {
    rejectedActions += 1;
  }

  // 2. Test unverified like (element stays unliked, value '0')
  const mockUnlikedElement = {
    isDisplayed: async () => false,
    getAttribute: async (attr: string) => (attr === 'value' ? '0' : null),
  };
  const mockDriverUnliked = {
    getPageSource: async () => '<XCUIElementTypeButton name="like-button" value="0" />',
    $: async () => mockUnlikedElement,
  } as any;
  const likeResult2 = await verifyLikeAction(mockDriverUnliked, false, 200);
  if (likeResult2.verified) {
    verifiedLikes += 1;
  } else {
    rejectedActions += 1;
  }

  // 3. Test verified comment sheet opened
  const mockDriverComment = {
    $: async (sel: string) => {
      if (sel.includes('comments') || sel.includes('comment') || sel.includes('Комментарии')) {
        return { isDisplayed: async () => true };
      }
      return { isDisplayed: async () => false };
    },
  } as any;
  const commentResult = await verifyCommentSheetAction(mockDriverComment, 500);
  if (commentResult.verified) {
    verifiedComments += 1;
  } else {
    rejectedActions += 1;
  }

  // 4. Test verified repost
  const mockDriverRepost = {
    $: async (sel: string) => {
      if (sel.includes('reposted') || sel.includes('repost') || sel.includes('поделились')) {
        return { isDisplayed: async () => true };
      }
      return { isDisplayed: async () => false };
    },
  } as any;
  const repostResult = await verifyRepostAction(mockDriverRepost, 500);
  if (repostResult.verified) {
    verifiedReposts += 1;
  } else {
    rejectedActions += 1;
  }

  // 5. Test verified follow
  const mockDriverFollow = {
    $: async () => ({
      isDisplayed: async () => true,
      getAttribute: async (attr: string) => (attr === 'label' ? 'Подписки' : null),
    }),
  } as any;
  const followResult = await verifyFollowAction(mockDriverFollow, 500);
  if (followResult.verified) {
    verifiedFollows += 1;
  } else {
    rejectedActions += 1;
  }

  console.log(`Verified Likes: ${verifiedLikes}/1 expected`);
  console.log(`Verified Comments: ${verifiedComments}/1 expected`);
  console.log(`Verified Reposts: ${verifiedReposts}/1 expected`);
  console.log(`Verified Follows: ${verifiedFollows}/1 expected`);
  console.log(`Rejected (Phantom) Actions: ${rejectedActions}/1 expected`);

  if (
    verifiedLikes === 1 &&
    verifiedComments === 1 &&
    verifiedReposts === 1 &&
    verifiedFollows === 1 &&
    rejectedActions === 1
  ) {
    console.log('✅ [Subagent: Action Verifier Test] PASSED: 100% accounting accuracy without phantom increments.');
  } else {
    console.error('❌ [Subagent: Action Verifier Test] FAILED: Accounting discrepancy detected.');
    process.exit(1);
  }
}

runActionVerifierSubagentTest().catch(err => {
  console.error('Error in subagent test:', err);
  process.exit(1);
});
