import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { User } from '../models/User.js';
import { Note } from '../models/Note.js';
import { Post } from '../models/Post.js';
import { HttpError } from '../utils/HttpError.js';
import { parsePagination, slicePage } from '../utils/paginate.js';
import { toObjectId } from '../utils/objectId.js';
import { parseInterests } from '../utils/interests.js';

function publicUser(user) {
  return {
    _id: user._id,
    name: user.name,
    email: user.email,
    role: user.role,
    interests: user.interests ?? [],
  };
}

export async function getMe(userId) {
  const user = await User.findById(userId);
  if (!user) {
    throw new HttpError(401, 'Unauthorized');
  }
  return publicUser(user);
}

export async function listUsers(query) {
  const { page, limit, skip } = parsePagination(query);
  const users = await User.find({}).sort({ _id: -1 }).skip(skip).limit(limit + 1);
  const { items, hasNextPage } = slicePage(users, limit);
  return {
    items: items.map(publicUser),
    page,
    limit,
    hasNextPage,
  };
}

export async function createUser(body, actor) {
  const { name, email, password, interests } = body;
  if (!name?.trim() || !email?.trim() || !password) {
    throw new HttpError(400, 'name, email, and password are required');
  }

  const passwordHash = await bcrypt.hash(password, 10);
  try {
    const user = await User.create({
      name: name.trim(),
      email: email.trim().toLowerCase(),
      passwordHash,
      role: 'user',
      interests: parseInterests(interests, { minCount: 1 }),
    });
    return publicUser(user);
  } catch (err) {
    if (err.code === 11000) {
      throw new HttpError(409, 'Email already in use');
    }
    throw err;
  }
}

export async function getUserById(userId) {
  toObjectId(userId);
  const user = await User.findById(userId);
  if (!user) {
    throw new HttpError(404, 'User not found');
  }
  return publicUser(user);
}

export async function updateUser(userId, body, actor) {
  toObjectId(userId);
  const user = await User.findById(userId);
  if (!user) {
    throw new HttpError(404, 'User not found');
  }

  if (String(actor._id) === String(user._id)) {
    if (body.role && body.role !== 'admin') {
      throw new HttpError(403, 'Forbidden');
    }
  }

  if (body.name !== undefined) user.name = String(body.name).trim();
  if (body.email !== undefined) user.email = String(body.email).trim().toLowerCase();
  if (Array.isArray(body.interests)) user.interests = parseInterests(body.interests, { minCount: 1 });
  if (body.password) {
    user.passwordHash = await bcrypt.hash(body.password, 10);
  }
  if (body.role !== undefined && body.role !== user.role) {
    if (String(actor._id) === String(user._id)) {
      throw new HttpError(403, 'Forbidden');
    }
    if (!['user', 'admin'].includes(body.role)) {
      throw new HttpError(400, 'Invalid role');
    }
    user.role = body.role;
  }

  try {
    await user.save();
  } catch (err) {
    if (err.code === 11000) {
      throw new HttpError(409, 'Email already in use');
    }
    throw err;
  }

  return publicUser(user);
}

export async function deleteUser(userId, actor) {
  toObjectId(userId);
  if (String(actor._id) === String(userId)) {
    throw new HttpError(403, 'Forbidden');
  }

  const user = await User.findById(userId);
  if (!user) {
    throw new HttpError(404, 'User not found');
  }

  await Note.deleteMany({ owner: user._id });
  await Post.deleteMany({ author: user._id });
  await user.deleteOne();

  return { message: 'User deleted' };
}

export async function usersByInterest(query) {
  const { page, limit, skip } = parsePagination(query);
  const groups = await User.aggregate([
    { $match: { interests: { $type: 'string' } } }, //so array elements are strings and non-string/broken entries are ignored
    { $unwind: '$interests' },//Splits an array field into one document per item 1 USER 2 INTERSET SPILT THAT USER 2 TIES WITH 2 INTERSET
    {
      $group: {
        _id: '$interests', //creates one group per unique interest name.
        count: { $sum: 1 }, //} adds 1 for each user in that group.
        users: { $push: { _id: '$_id', name: '$name' } }, //collects ID, NAMES objects into a users array for that interest.
      },
    },
    { $sort: { count: -1, _id: 1 } },//Orders the most popular interests first BY -1 COUNT RESULT ,
                                     //breaking ties alphabetically by interest name   
    { $skip: skip }, // FROM query SO THAT WE DONT LOAD ALL USER IN SINGLE PAGE 
    { $limit: limit + 1 }, // FROM query SO THAT WE CAN CHECK DOES THERE MORE INTERSET MATCEHS GROUPS
  ]);

  const { items, hasNextPage } = slicePage(groups, limit); //trims the extra + 1 group and sets hasNextPage
  return {
    items: items.map((g) => ({   
      interest: g._id,   // Renames _id to interest so the returned JSON has interest, count, users instead of raw _id
      count: g.count,
      users: g.users,
    })),
    page,
    limit,
    hasNextPage,
  };
}

export async function getUserPosts(userId, query) {
  const { page, limit, skip } = parsePagination(query);
  const objectId = toObjectId(userId, 'Invalid user id');

  const [result] = await User.aggregate([
    { $match: { _id: objectId } }, //Finds the single user matching posts 
    { $project: { name: 1 } }, //Keeps only _id and name on the user document, else drop 
    {
      $lookup: {     //Runs a join against the 'posts' collection
        from: 'posts', //targets the posts collection
        localField: '_id',  //matches the user's _id
        foreignField: 'author', //author on documents in posts
        pipeline: [
                                //runs a sub-pipeline inside $lookup so MongoDB sorts newest posts first
          { $sort: { _id: -1 } }, //
          { $skip: skip }, //skips earlier pages, and fetches limit + 1 posts for just this author.
          { $limit: limit + 1 },
        ],
        as: 'posts', //stores the resulting post array on result.posts
      },
    },
  ]);

  if (!result) {
    throw new HttpError(404, 'User not found');
  }

  const { posts, ...user } = result; //separates the posts array from the remaining user fields (_id, name)
  const { items, hasNextPage } = slicePage(posts, limit); //checks whether another page of posts exists (hasNextPage) and slices posts down to limit items

  return {
    _id: user._id,
    name: user.name,
    posts: items,
    page,
    limit,
    hasNextPage,
  };
}
