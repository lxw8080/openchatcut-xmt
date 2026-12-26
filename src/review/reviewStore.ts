import type { ReviewComment } from './reviewModel';
import { fetchXmtReviewComments, saveXmtReviewComments } from '../xmt/projectBridge';
import { isReviewComment } from './reviewModel';

// xmt fork：评论直达宿主 API（reviewCommentsUrl），非 2xx 即 throw —— 评论是
// 人一条条写的复核意见，写不进去必须可见地失败，绝不能静默落到本地存储。

export async function loadReviewComments(_projectId: string) {
  const { comments, revision } = await fetchXmtReviewComments();
  if (!comments.every(isReviewComment)) throw new Error('评论数据不完整，请重新加载。');
  return { comments, revision };
}

export async function saveReviewComments(_projectId: string, comments: ReviewComment[], revision: string) {
  if (!comments.every(isReviewComment)) throw new Error('评论数据不完整，请重新加载。');
  return saveXmtReviewComments(comments, revision);
}
