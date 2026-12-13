import {DOMParser, type Element, Node} from '@xmldom/xmldom';

import {setDictionaryEntry} from '../dictionary.js';
import {getLogger} from '../logger.js';
import type {PlistArray, PlistDictionary, PlistValue} from '../types.js';
import {
  cleanXmlWithReplacementChar,
  ensureString,
  findFirstReplacementCharacter,
  fixMultipleXmlDeclarations,
  hasUnicodeReplacementCharacter,
  isValidXml,
  removeExtraContentAfterPlist,
  trimBeforeXmlDeclaration,
} from './utils.js';
import {isVerboseErrorLoggingEnabled} from './verbose-logging.js';

const errorLog = getLogger('PlistError');

/**
 * Parses an XML plist string into a JavaScript object
 *
 * @param xmlData - XML plist data as string or Buffer
 * @returns Parsed JavaScript object
 */
export function parsePlist(xmlData: string | Buffer): PlistDictionary {
  let xmlStr = ensureString(xmlData);

  xmlStr = trimBeforeXmlDeclaration(xmlStr);

  if (hasUnicodeReplacementCharacter(xmlStr)) {
    const badCharPos = findFirstReplacementCharacter(xmlStr);
    xmlStr = cleanXmlWithReplacementChar(xmlStr, badCharPos);
  }

  if (!isValidXml(xmlStr)) {
    if (isVerboseErrorLoggingEnabled()) {
      errorLog.debug(`Invalid XML: missing root element - XML content: ${xmlStr.substring(0, 200)}...`);
    }
    throw new Error('Invalid XML: missing root element or malformed XML');
  }

  xmlStr = fixMultipleXmlDeclarations(xmlStr);

  xmlStr = removeExtraContentAfterPlist(xmlStr);

  const parser = new DOMParser({
    errorHandler(level, message) {
      if (level === 'fatalError') {
        throw new Error(`Fatal XML parsing error: ${message}`);
      }
      return true;
    },
  });

  const doc = parser.parseFromString(xmlStr, 'text/xml');

  if (!doc) {
    throw new Error('Invalid XML response');
  }

  const plistElements = doc.getElementsByTagName('plist');
  if (plistElements.length === 0) {
    throw new Error('No plist element found in XML');
  }

  const rootDict = doc.getElementsByTagName('dict')[0];
  if (!rootDict) {
    return {};
  }

  return parseDict(rootDict);

  /**
   * Parse a plist XML node into its corresponding JavaScript value.
   */
  function parseNode(node: Element): PlistValue {
    if (!node) {
      return null;
    }

    switch (node.nodeName) {
      case 'dict':
        return parseDict(node);
      case 'array':
        return parseArray(node);
      case 'string':
        return node.textContent || '';
      case 'integer':
        return parseInteger(node.textContent || '0');
      case 'real':
        return parseFloat(node.textContent || '0');
      case 'true':
        return true;
      case 'false':
        return false;
      case 'date':
        return new Date(node.textContent || '');
      case 'data':
        if (!node.textContent) {
          return null;
        }
        try {
          return Buffer.from(node.textContent, 'base64');
        } catch {
          return node.textContent;
        }
      default:
        return node.textContent || null;
    }
  }

  /**
   * Parse a plist `<dict>` element into a JavaScript object.
   * Only direct-child `<key>` elements are considered: getElementsByTagName
   * is recursive and would flatten keys of nested dicts into the parent.
   */
  function parseDict(dictNode: Element): PlistDictionary {
    const obj: PlistDictionary = {};
    let childNode = dictNode.firstChild;

    while (childNode) {
      const keyNode = childNode;
      childNode = childNode.nextSibling;

      if (keyNode.nodeType !== Node.ELEMENT_NODE || keyNode.nodeName !== 'key') {
        continue;
      }

      const keyName = keyNode.textContent || '';
      let valueNode = keyNode.nextSibling;

      while (valueNode && valueNode.nodeType !== Node.ELEMENT_NODE) {
        valueNode = valueNode.nextSibling;
      }

      if (valueNode) {
        setDictionaryEntry(obj, keyName, parseNode(valueNode as Element));
        // Skip ahead of the parsed value so the loop doesn't re-visit it
        childNode = valueNode.nextSibling;
      }
    }

    return obj;
  }

  /**
   * Parse a plist `<array>` element into a JavaScript array.
   */
  function parseArray(arrayNode: Element): PlistArray {
    const result: PlistArray = [];
    let childNode = arrayNode.firstChild;

    while (childNode) {
      if (childNode.nodeType === Node.ELEMENT_NODE) {
        result.push(parseNode(childNode as Element));
      }
      childNode = childNode.nextSibling;
    }

    return result;
  }
}

/**
 * Parses the text of an `<integer>` tag: a decimal or `0x` hexadecimal value with an optional
 * sign, as plistlib and CoreFoundation read it. Like the binary parser, a value that a number
 * cannot hold exactly, such as a 64-bit identifier past 2^53, is returned as a bigint.
 * Any other text is parsed with `parseInt`, as before.
 */
function parseInteger(text: string): number | bigint {
  const match = /^\s*([+-]?)(0[xX][\da-fA-F]+|\d+)\s*$/.exec(text);
  if (!match) {
    return parseInt(text, 10);
  }
  const magnitude = BigInt(match[2]);
  const value = match[1] === '-' ? -magnitude : magnitude;
  const numberValue = Number(value);
  // past ~1.8e308 the number is Infinity, which BigInt() rejects: keep the exact bigint
  return Number.isFinite(numberValue) && BigInt(numberValue) === value ? numberValue : value;
}
