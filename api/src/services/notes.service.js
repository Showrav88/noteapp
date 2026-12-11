import { Note } from '../models/Note.js';
import { HttpError } from '../utils/HttpError.js';
import { parsePagination, slicePage } from '../utils/paginate.js';
import { toObjectId } from '../utils/objectId.js';

function ownerSummary(owner) {
  if (owner && typeof owner === 'object' && owner._id) {
    return {
      _id: owner._id,
      name: owner.name,
      email: owner.email,
    };
  }
  return { _id: owner };
}

function noteDto(note, { includeOwnerProfile = false } = {}) {
  return {
    _id: note._id,
    owner: includeOwnerProfile ? ownerSummary(note.owner) : note.owner,
    title: note.title,
    body: note.body,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
  };
}
//// Tells Mongoose to replace the `owner` ObjectId with the user's `name` and `email`
const populateOwner = { path: 'owner', select: 'name email' };

export async function listMyNotes(ownerId, query) {
  const { page, limit, skip } = parsePagination(query);
  const notes = await Note.find({ owner: ownerId }).sort({ _id: -1 }).skip(skip).limit(limit + 1);
  const { items, hasNextPage } = slicePage(notes, limit);
  return {
    items: items.map(noteDto),
    page,
    limit,
    hasNextPage,
  };
}

export async function listAllNotes(query) {
  const { page, limit, skip } = parsePagination(query);
  const filter = {}; //an empty MongoDB filter object
  if (query.owner) {  //Checks whether the caller passed an owner query parameter
    // User asked for a owner id , add a condition to `filter`:
    filter.owner = toObjectId(query.owner, 'Invalid owner id');  //Validates and converts query.owner into a MongoDB ObjectId
                                                          
                                                                //then attaches it to filter.owner so only that user's notes are matched. 
  }
  // Now `filter` is passed to `find`:
// - Without `?owner=...` -> Note.find({})
// - With `?owner=123`    -> Note.find({ owner: ObjectId('123') })

  
  
  const notes = await Note.find(filter)   //Note.find(filter) search rule ({} = no restriction,so match all notes). 
                                           //Note.find(filter) sends that rule to MongoDB, 
                                          //gets the matching notes back, and const notes = ... saves those returned notes into notes.
    .sort({ _id: -1 })
    .skip(skip)
    .limit(limit + 1)
    .populate(populateOwner);
  const { items, hasNextPage } = slicePage(notes, limit);
  return {
    items: items.map((note) => noteDto(note, { includeOwnerProfile: true })),
    page,
    limit,
    hasNextPage,
  };
}

export async function createNote(ownerId, body) {
  if (!body.title?.trim()) {
    throw new HttpError(400, 'title is required');
  }
  const note = await Note.create({
    owner: ownerId,
    title: body.title.trim(),
    body: body.body ?? '',
  });
  return noteDto(note);
}

export async function getNote(noteId, user) {
  // Validate that `noteId` is a valid MongoDB ObjectId before querying.
  toObjectId(noteId);

  // Declared with `let` because `note` is assigned inside either the `if` or `else` branch.
  let note;

  // Strict equality (===) checks both value and data type (`'admin'`).
  const isAdmin = user.role === 'admin';

  if (isAdmin) {
    // Admins can fetch a single note by _id regardless of owner, with owner profile populated.
    note = await Note.findById(noteId).populate(populateOwner);
  } else {
    // Regular users can only fetch a single note matching BOTH`_id and their own owner ID.
    note = await Note.findOne({ _id: noteId, owner: user._id });
  }

  // Throws 404 both when a note doesn't exist and when a regular user tries to read someone else's note.
  if (!note) {
    throw new HttpError(404, 'Note not found');
  }

  // Include owner profile details for admins; keep default (false) for regular users.
  return noteDto(note, { includeOwnerProfile: isAdmin });
}

export async function updateNote(noteId, user, body) {
  toObjectId(noteId);
  const note = await Note.findOne({ _id: noteId, owner: user._id });
  if (!note) {
    throw new HttpError(404, 'Note not found');
  }
  if (body.title !== undefined) {
    if (!String(body.title).trim()) {
      throw new HttpError(400, 'title is required');
    }
    note.title = String(body.title).trim();
  }
  if (body.body !== undefined) {
    note.body = String(body.body);
  }
  await note.save();
  return noteDto(note);
}

export async function deleteNote(noteId, user) {
  toObjectId(noteId);
  const note = await Note.findOneAndDelete({ _id: noteId, owner: user._id });
  if (!note) {
    throw new HttpError(404, 'Note not found');
  }
  return { message: 'Note deleted' };
}
